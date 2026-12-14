// Landing operations: commit, take main in, land locally by a method, build and push a landing
// onto origin's main, open or merge a PR. Each returns a ShipResult the shell reads out where the work is. Toyon-owned branches are rebased onto main
// rather than merged with it, so a branch reads as if it started from today's main and every
// method after that is one command; a branch someone adopted keeps its history and is merged with.

import { existsSync } from "node:fs";
import {
  baseIsRemote,
  baseOf,
  DEFAULT_MERGE_METHOD,
  describeDuration,
  type MergeMethod,
  type PrState,
  type RepoInfo,
  type TrunkStatus,
} from "@toyon/shared";
import { shellCommand } from "@toyon/shared/tool-path";
import { GIT, git, gitRaw, NO_PROMPT, nulSplit, RUN_CEILING_MS, run, runWatched, type Watched } from "./exec.ts";
import { githubRepoUrl } from "./forge.ts";
import { enqueuePr, gh, ghMethod, prNumberOf, viewQueue } from "./gh.ts";
import { aheadBehind, behindUpstream, reaches, statusFiles } from "./status.ts";

export interface ShipResult {
  ok: boolean;
  /** a page the press could not finish without, which the shell opens: the compare page of a
   * branch pushed where no `gh` could open its PR. A PR the route opened or found is `pr`, and
   * its page is the person's to open from the row, since a land is often pressed and left. */
  url?: string;
  message: string;
  /** the rebase or merge hit conflicts and was aborted, or the branch holds a merge a landing by
   * rebase cannot take: the failures an agent can be asked to resolve, named by what clears them
   * so the ask is for the same thing */
  conflict?: "rebase" | "merge";
  /** the files the uncommitted work clashed in, when the branch's commits took the base and the
   * work carried across a sync did not fit back over it */
  carried?: string[];
  /** the step that stopped on the conflict, when one ran and its row is on the chat: a branch
   * refused for holding a merge ran nothing */
  step?: StepRow;
  /** the hook that refused the step, and the step as its row on the chat holds it */
  hook?: StepRow & { name: string };
  /** the PR the route opened or found, for the record */
  pr?: Omit<PrState, "at">;
  /** the PR went into its base's merge queue rather than merging: the row reads as queued until
   * the poll reads the queue's own word */
  queued?: boolean;
}

/** no step of a landing runs longer than this, the ceiling every plain git call has: a hook that
 * waits on something nobody can answer would otherwise hold the press, and the repo lock with it,
 * forever. A commit runs under the settings' own ceiling instead (`timeouts.commit`), since its
 * pre-commit hook is where a suite that takes twenty minutes legitimately runs. */
export const STEP_TIMEOUT_MS = RUN_CEILING_MS;

/** how one step is run beyond the command: its ceiling, and what the wait on it may report */
export interface StepOpts {
  timeoutMs?: number;
  onSpawn?: (pid: number, kill: () => void) => void;
  onHook?: (hook: string | undefined) => void;
}

/** a step as its row on the chat holds it: the row, the command it names, and what it printed */
export interface StepRow {
  toolId: string;
  command: string;
  text: string;
}

/** what a step left, and whether what it printed is on the chat already, so the message can
 * point there rather than quote it; `toolId` and `command` are that row's */
export type StepResult = Watched & { shown?: boolean; toolId?: string; command?: string };

/** the failed step's row, when what it printed went on the chat */
function rowOf(r: StepResult): StepRow | undefined {
  return r.shown && r.toolId && r.command ? { toolId: r.toolId, command: r.command, text: r.text } : undefined;
}

/** How a landing's steps are run. `step` names the one starting, for the person waiting on the
 * press; `git` runs one git command with its output watched, so a hook's minutes read live and
 * what it printed is kept whole when it refuses. `sh` runs a command the repo's settings wrote,
 * through the person's login shell, as it would be typed in the worktree. `moving` brackets the steps that rewrite the
 * worktree's files (a rebase, a merge, the carry, a landing commit built on a detached HEAD):
 * the one stretch of an op an agent must not start work in. A commit's hooks, a fetch, a push
 * and gh move no file and run outside it. The daemon
 * passes the watch that writes the worktree's transcript and holds its agent's queue; a caller
 * with no one watching (a pull on main, a test) runs UNWATCHED. */
export interface LandWatch {
  step(name: string): void;
  git(cwd: string, args: string[]): Promise<StepResult>;
  sh(cwd: string, command: string, env?: Record<string, string>): Promise<StepResult>;
  moving<T>(run: () => Promise<T>): Promise<T>;
}

/** one git step, run to completion, to the ceiling, or to a stop pressed on its row */
export const stepRun = (
  cwd: string,
  args: string[],
  onText?: (text: string) => void,
  signal?: AbortSignal,
  opts: StepOpts = {},
): Promise<Watched> =>
  runWatched(GIT, args, cwd, { env: NO_PROMPT, onText, signal, ...opts, timeoutMs: opts.timeoutMs ?? STEP_TIMEOUT_MS });

export const UNWATCHED: LandWatch = {
  step() {},
  git: (cwd, args) => stepRun(cwd, args),
  // a login shell, so PATH is the person's own and a gh extension or a team's tool is found
  sh: (cwd, command, env) => {
    const [file, args] = shellCommand(command);
    return runWatched(file, args, cwd, { env, timeoutMs: STEP_TIMEOUT_MS });
  },
  moving: (run) => run(),
};

/** git's own refusal to commit for want of a name and email, as it words it. A cloned or an
 * opened project can meet it: only a project made here is given the account's own. */
const NO_IDENTITY = /Please tell me who you are|unable to auto-detect email address|empty ident name/;

/** what that refusal says instead: where to set the two in Toyon */
export const NO_IDENTITY_MESSAGE =
  'git has no name and email on this Mac. Set them with "git name and email" in the command palette.';

/** the message for a step git refused: where its output went, or its first words when no
 * transcript took them. A step killed at the ceiling says so, since its output ends mid-run. */
export function refused(what: string, r: StepResult, n = 200): string {
  // git wanted a name and email: its own words are a page of terminal commands, and the way to
  // set them here is one line
  if (NO_IDENTITY.test(`${r.err}\n${r.text}`)) return NO_IDENTITY_MESSAGE;
  if (r.exit === "timeout") {
    const after = describeDuration(r.ceilingMs ?? STEP_TIMEOUT_MS);
    return `${what} gave up after ${after}${r.shown ? "; what it printed is on the chat" : ""}`;
  }
  return `${what}: ${r.shown ? "what git and its hooks printed is on the chat" : r.err.slice(0, n)}`;
}

/** a step git refused, as the result: `refused`'s message, and the hook that turned it down when
 * the step ran to its own exit and what the hook printed is on the chat. A step stopped or killed
 * at its ceiling names no hook: nothing refused it. */
export function stepRefused(what: string, r: StepResult, n = 200): ShipResult {
  const row = typeof r.exit === "number" && r.hook ? rowOf(r) : undefined;
  return {
    ok: false,
    message: refused(what, r, n),
    ...(row && r.hook ? { hook: { ...row, name: r.hook } } : {}),
  };
}

/** User-initiated commit of everything in the worktree, with the user's message. */
export async function commitWorktree(
  worktreePath: string,
  message: string,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult> {
  if ((await statusFiles(worktreePath)).length === 0) return { ok: false, message: "nothing to commit" };
  await git(worktreePath, "add", "-A");
  w.step("committing");
  const c = await w.git(worktreePath, ["commit", "-m", message]);
  if (!c.ok) return stepRefused("commit refused", c);
  return { ok: true, message: `committed: ${message}` };
}

/** Landing moves committed work; what is uncommitted is committed first or refused. */
async function requireClean(worktreePath: string): Promise<ShipResult | null> {
  if ((await statusFiles(worktreePath)).length > 0) {
    return { ok: false, message: "uncommitted changes: commit them first (or ask the agent to finish up)" };
  }
  return null;
}

/** The files git named when it refused to move a checkout over them. A merge or fast-forward
 * checks every file it would rewrite against the working tree before touching any, and aborts
 * listing the ones in the way under one of two headers (tracked edits, untracked files); what is
 * uncommitted elsewhere in the tree is no concern of its and stays as it was. Empty when the
 * refusal was about something else. */
export function overwritten(text: string): string[] {
  const files: string[] = [];
  let listing = false;
  for (const line of text.split("\n")) {
    if (/would be overwritten by (merge|checkout):\s*$/.test(line)) {
      listing = true;
    } else if (listing && line.startsWith("\t")) {
      files.push(line.trim());
    } else {
      listing = false;
    }
  }
  return files;
}

/** The lock file git named when it would not start over one: another git is writing in that
 * checkout, or one that was killed mid-write left the file behind, and git waits on it for good.
 * Undefined when the refusal was about something else. */
export function lockInTheWay(text: string): string | undefined {
  return /Unable to create '(.+\.lock)': File exists/.exec(text)?.[1];
}

const listed = (files: string[]) =>
  files.length > 3 ? `${files.slice(0, 3).join(", ")} and ${files.length - 3} more` : files.join(", ");

/** why a landing or pull stood: the files on main in its way, named so the person knows which of
 * main's uncommitted files to commit or stash, rather than told to clear all of them */
function inTheWay(defaultBr: string, what: string, files: string[]): string {
  return `${defaultBr} has uncommitted files the ${what} would overwrite (${listed(files)}): commit or stash them there first`;
}

/** why a sync over a dirty tree stood: a file git does not track here that main now has */
function untrackedInTheWay(defaultBr: string, files: string[]): string {
  return `${defaultBr} has files that are untracked here (${listed(files)}): move or delete them, then sync`;
}

/** The main checkout can take the landing: on its branch, and clean when the method needs it.
 * A fast-forward or merge refuses on its own the one thing that matters, an uncommitted file it
 * would rewrite, and leaves the rest alone, so an edit that has nothing to do with the branch
 * (a version bump waiting on a release, a local config tweak) blocks nothing. A squash cannot be
 * given that: its recovery from a refused commit is a hard reset, which would take every
 * uncommitted file with it, so it wants the tree clean before it starts. */
async function requireMainReady(repoPath: string, defaultBr: string, clean: boolean): Promise<ShipResult | null> {
  const current = await git(repoPath, "branch", "--show-current");
  if (current.out !== defaultBr) {
    return { ok: false, message: `main checkout is on '${current.out}', not ${defaultBr}; switch it first` };
  }
  if (clean && (await statusFiles(repoPath)).length > 0) {
    return { ok: false, message: `${defaultBr} has uncommitted changes: commit or stash them there first` };
  }
  return null;
}

/** Where a sync keeps the uncommitted work it set aside until it is back in the tree. Under
 * refs/worktree/, which git keeps per worktree, so two syncs never share it and none of them
 * touches the stash stack every worktree shares. */
export const CARRIED = "refs/worktree/toyon/carried";

interface Aside {
  sha: string;
  /** the branch before main came in, to return to when the work no longer fits over it */
  head: string;
}

/** The tracked changes as a stash commit, and the tree reset under them: what `--autostash` does,
 * with the commit held under a ref this side knows, so the way back never guesses which stash is
 * its own. Null when nothing tracked is uncommitted: an untracked file is not moved by a rebase or
 * a merge, and git refuses by name the one that is in the way. */
async function setAside(worktreePath: string): Promise<Aside | ShipResult | null> {
  const head = await git(worktreePath, "rev-parse", "HEAD");
  const made = await git(worktreePath, "stash", "create");
  if (!head.ok || !made.ok) {
    return { ok: false, message: `could not set the uncommitted changes aside: ${made.err.slice(0, 200)}` };
  }
  if (!made.out) return null;
  const kept = await git(worktreePath, "update-ref", CARRIED, made.out);
  const cleared = kept.ok ? await git(worktreePath, "reset", "--hard", "-q") : kept;
  if (!cleared.ok) {
    return { ok: false, message: `could not set the uncommitted changes aside: ${cleared.err.slice(0, 200)}` };
  }
  return { sha: made.out, head: head.out };
}

/** The work set aside, back over whatever the sync left. Over the new base it may no longer fit;
 * then the branch returns to where it was and the work goes back exactly, index included, so a
 * sync that did not succeed leaves no trace, and the clash is the agent's to resolve the way a
 * conflict in the branch's own commits is: the same ask, with the files named, since no step on
 * the chat shows them. The ref goes only once the work is in the tree. */
async function putBack(
  worktreePath: string,
  defaultBr: string,
  how: "rebase" | "merge",
  aside: Aside,
  taken: ShipResult,
): Promise<ShipResult> {
  let clash: string[] | null = null;
  if (taken.ok) {
    const applied = await git(worktreePath, "stash", "apply", aside.sha);
    if (applied.ok) {
      await git(worktreePath, "update-ref", "-d", CARRIED);
      return taken;
    }
    const unmerged = await gitRaw(worktreePath, "diff", "--name-only", "-z", "--diff-filter=U");
    clash = nulSplit(unmerged.out);
    await git(worktreePath, "reset", "--hard", "-q", aside.head);
  }
  const back = await git(worktreePath, "stash", "apply", "--index", aside.sha);
  if (!back.ok) {
    return {
      ok: false,
      message: `sync stopped with the uncommitted changes set aside: git stash apply ${CARRIED} in the worktree brings them back`,
    };
  }
  await git(worktreePath, "update-ref", "-d", CARRIED);
  if (!clash) return taken;
  const named = clash.length ? ` (${listed(clash)})` : "";
  const ask = how === "rebase" ? `rebase onto ${defaultBr}` : `merge ${defaultBr}`;
  return {
    ok: false,
    conflict: how,
    carried: clash,
    message: `the uncommitted changes here conflict with ${defaultBr}${named}: ask the agent to ${ask} and resolve them`,
  };
}

const MIDWAY = [
  ["MERGE_HEAD", "merge"],
  ["rebase-merge", "rebase"],
  ["rebase-apply", "rebase"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
] as const;

/** The operation stopped halfway in the worktree, if any: a merge staged and not committed, a
 * rebase waiting on a conflict. Its record is a file under the git dir, which no stash holds and
 * a hard reset deletes, so carrying the tree across a sync would hand the changes back as
 * ordinary staged files with the merge forgotten: committed like that, main's commits read as
 * the branch's own work. */
async function midway(worktreePath: string): Promise<string | null> {
  const args = MIDWAY.flatMap(([file]) => ["--git-path", file]);
  const r = await git(worktreePath, "rev-parse", "--path-format=absolute", ...args);
  if (!r.ok) return null;
  const at = r.out.split("\n").findIndex((file) => file && existsSync(file));
  return MIDWAY[at]?.[1] ?? null;
}

/** Take main into the branch: a rebase for a branch toyon owns, a merge for one it adopted or one
 * that holds a merge already. Both
 * leave the tree as it was on a conflict. A dirty tree is refused, unless the caller asks for the
 * uncommitted work to be carried across: set aside, and put back over the new base. A merge or
 * rebase left unfinished in the tree is refused either way. */
export async function takeMainIn(
  worktreePath: string,
  defaultBr: string,
  own: boolean,
  w: LandWatch = UNWATCHED,
  carry = false,
): Promise<ShipResult> {
  const unfinished = await midway(worktreePath);
  if (unfinished) {
    return { ok: false, message: `a ${unfinished} is unfinished here: finish or abort it first` };
  }
  if (!carry) {
    const cErr = await requireClean(worktreePath);
    if (cErr) return cErr;
  }
  const { behind } = await aheadBehind(worktreePath, defaultBr);
  if (behind === 0) return { ok: true, message: `already up to date with ${defaultBr}` };
  const how = await howToBring(worktreePath, defaultBr, own);
  return w.moving(async () => {
    const aside = carry ? await setAside(worktreePath) : null;
    if (aside && "message" in aside) return aside;
    const taken = await bringIn(worktreePath, defaultBr, how, behind, w);
    return aside ? putBack(worktreePath, defaultBr, how, aside, taken) : taken;
  });
}

/** A landing by rebase puts the branch's commits on main as they are, so a merge among them lands
 * too, on a main the method keeps to one line. Flattening it here would drop whatever the merge
 * resolved without a word, so the branch is refused and the rebase is asked for instead. */
export async function requireLinear(worktreePath: string, base: string): Promise<ShipResult | null> {
  if (!(await holdsMerge(worktreePath, base))) return null;
  return {
    ok: false,
    conflict: "rebase",
    message: `the branch holds a merge commit, which landing by rebase would put on ${base}: ask the agent to rebase onto ${base} first`,
  };
}

/** The method a local landing goes by where the repo names none: a fast-forward, which is all a
 * branch holding the base needs, and a merge commit for a branch that holds a merge. Nobody who
 * chose no method chose to be refused, and that merge fast-forwarded would become the base's tip,
 * with the branch as its first parent and the base's own line as the side one. Read once the base
 * is taken in, which is where an adopted branch that was behind gets its merge. */
export async function unsetMethod(worktreePath: string, base: string): Promise<MergeMethod> {
  return (await holdsMerge(worktreePath, base)) ? "merge" : DEFAULT_MERGE_METHOD;
}

async function holdsMerge(worktreePath: string, base: string): Promise<boolean> {
  const merges = await git(worktreePath, "rev-list", "--merges", "--count", `${base}..HEAD`);
  return merges.ok && merges.out !== "0";
}

/** How the base comes into the branch: a rebase for a branch toyon owns, a merge for one it
 * adopted. A rebase replays the branch's commits and drops the merges among them, and with a
 * merge goes the conflict it resolved: the rebase would meet that conflict again on every sync,
 * whatever was done about it. So a branch that holds one is merged with, which keeps the
 * resolution. */
async function howToBring(worktreePath: string, defaultBr: string, own: boolean): Promise<"rebase" | "merge"> {
  if (!own) return "merge";
  const merges = await git(worktreePath, "rev-list", "--merges", "--count", `${defaultBr}..HEAD`);
  return merges.out === "0" ? "rebase" : "merge";
}

async function bringIn(
  worktreePath: string,
  defaultBr: string,
  how: "rebase" | "merge",
  behind: number,
  w: LandWatch,
): Promise<ShipResult> {
  if (how === "rebase") {
    w.step(`rebasing onto ${defaultBr}`);
    const r = await w.git(worktreePath, ["rebase", defaultBr]);
    if (!r.ok) {
      await git(worktreePath, "rebase", "--abort");
      const files = overwritten(r.text);
      if (files.length) return { ok: false, message: untrackedInTheWay(defaultBr, files) };
      const ask = `rebase onto ${defaultBr} conflicts: ask the agent to rebase onto ${defaultBr} and resolve them`;
      const step = rowOf(r);
      return {
        ok: false,
        conflict: "rebase",
        ...(step ? { step } : {}),
        message: r.shown ? `${ask}; the conflicts are on the chat` : `${ask} (${r.text.slice(0, 200)})`,
      };
    }
    return { ok: true, message: `rebased onto ${defaultBr}, ${behind} commit(s) behind before` };
  }
  w.step(`merging ${defaultBr} in`);
  const m = await w.git(worktreePath, ["merge", "--no-edit", defaultBr]);
  if (!m.ok) {
    const files = overwritten(m.text);
    if (files.length) return { ok: false, message: untrackedInTheWay(defaultBr, files) };
    return mergeFailure(
      worktreePath,
      m,
      `sync conflicts with ${defaultBr}: ask the agent to merge ${defaultBr} and resolve them`,
    );
  }
  return { ok: true, message: `synced ${behind} commit(s) from ${defaultBr}` };
}

/** Land the branch on main in the main checkout by the method: a merge commit, one squashed
 * commit carrying `message`, or a fast-forward. The branch is expected to hold main already
 * (takeMainIn), so the fast-forward is exact and the merge commit records only the landing. */
export async function landLocally(
  worktreePath: string,
  branch: string,
  repoPath: string,
  defaultBr: string,
  method: MergeMethod,
  message: string,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult> {
  const cErr = await requireClean(worktreePath);
  if (cErr) return cErr;
  const { ahead } = await aheadBehind(worktreePath, defaultBr);
  if (ahead === 0) return { ok: false, message: `nothing to merge: no commits ahead of ${defaultBr}` };
  const mErr = await requireMainReady(repoPath, defaultBr, method === "squash");
  if (mErr) return mErr;
  if (method === "rebase") {
    w.step(`moving ${defaultBr} onto the branch`);
    const ff = await w.git(repoPath, ["merge", "--ff-only", branch]);
    if (!ff.ok) {
      const files = overwritten(ff.text);
      if (files.length) return { ok: false, message: inTheWay(defaultBr, "landing", files) };
      return { ok: false, message: `${branch} is not a fast-forward of ${defaultBr}: take ${defaultBr} in first` };
    }
    return { ok: true, message: `${defaultBr} moved onto ${branch}` };
  }
  if (method === "squash") {
    w.step(`squashing onto ${defaultBr}`);
    const s = await w.git(repoPath, ["merge", "--squash", branch]);
    if (!s.ok) {
      await git(repoPath, "reset", "--hard", "HEAD");
      return mergeFailure(repoPath, s, `merge conflicts with ${defaultBr}: take ${defaultBr} in first`);
    }
    const c = await w.git(repoPath, ["commit", "-m", message]);
    if (!c.ok) {
      await git(repoPath, "reset", "--hard", "HEAD");
      return stepRefused("squash commit refused", c);
    }
    return { ok: true, message: `squashed ${branch} onto ${defaultBr}` };
  }
  w.step(`merging into ${defaultBr}`);
  const m = await w.git(repoPath, ["merge", "--no-ff", "--no-edit", branch]);
  if (!m.ok) {
    const files = overwritten(m.text);
    if (files.length) return { ok: false, message: inTheWay(defaultBr, "landing", files) };
    return mergeFailure(repoPath, m, `merge conflicts with ${defaultBr}: take ${defaultBr} in first`);
  }
  return { ok: true, message: `merged ${branch} into ${defaultBr}` };
}

/** What a squash lands under, and a PR opens with: the one commit's own message when the branch
 * holds one; else the suggestion, or the newest commit's subject, over the branch's earlier
 * subjects, since either names the newest work alone and the squash carries every commit. A
 * message the person typed (`typed`) is theirs for the whole squash and outranks the one commit's
 * own. One shape whatever the inputs (a subject, a blank line, a body), since a commit-msg hook
 * reads it. */
export async function squashMessage(
  worktreePath: string,
  defaultBr: string,
  suggested?: string,
  typed = false,
): Promise<string> {
  const n = await git(worktreePath, "rev-list", "--count", `${defaultBr}..HEAD`);
  if (n.out === "1") {
    if (typed && suggested) return suggested;
    const one = await git(worktreePath, "log", "-1", "--format=%B");
    if (one.ok && one.out.trim()) return one.out.trim();
  }
  // oldest first, as the squash's story reads; a merge taken in on the way is not work it carries
  const log = await git(worktreePath, "log", "--reverse", "--no-merges", "--format=%s", `${defaultBr}..HEAD`);
  const subjects = log.out.split("\n").filter(Boolean);
  const [first = "", ...rest] = (suggested ?? subjects.at(-1) ?? "land").split("\n");
  const subject = first.trim();
  // the newest commit is the suggestion's own, so its subject is not listed under it twice; an
  // older commit that happens to share the subject is still work the squash carries
  const others = subjects.at(-1) === subject ? subjects.slice(0, -1) : subjects;
  const body = [
    rest.join("\n").trim(),
    others.length ? `Squashed with the branch's earlier commits:\n${others.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  return body ? `${subject}\n\n${body}` : subject;
}

/** a message as a PR takes it: its first line the title, the rest the body */
export function splitMessage(text: string): { subject: string; body?: string } {
  const [first = "", ...rest] = text.split("\n");
  const body = rest.join("\n").trim();
  return { subject: first.trim(), ...(body ? { body } : {}) };
}

/** what a fast-forward onto the last fetch found: `moved` when main took commits, and why it was
 * left where it was otherwise, in the trunk's own words (see TrunkStatus.stale) */
export type TrunkFf = ShipResult & { moved?: boolean; stale?: TrunkStatus["stale"] };

/** The fast-forward alone, onto what the last fetch brought. The fetch is the slow half and holds
 * the network for seconds, so the trunk's own sync runs it outside the repo lock and takes only
 * this step inside. Git's own refusal of an uncommitted file the pull would overwrite is the
 * guard: main is `stale: "dirty"` with the files named, and every other uncommitted file on it
 * rides along untouched, as it would under a pull typed in a terminal. A lock file left in the
 * checkout is `stale: "locked"`, named the same way. */
export async function fastForwardFetched(repoPath: string, defaultBr: string): Promise<TrunkFf> {
  const current = await git(repoPath, "branch", "--show-current");
  if (current.out !== defaultBr) {
    return { ok: false, message: `main checkout is on '${current.out}', not ${defaultBr}; switch it first` };
  }
  const behind = await behindUpstream(repoPath);
  if (behind === null) {
    return { ok: false, stale: "no-upstream", message: `${defaultBr} has no upstream to pull from` };
  }
  if (behind === 0) return { ok: true, moved: false, message: "already up to date with origin" };
  const m = await git(repoPath, "merge", "--ff-only", "@{upstream}");
  if (!m.ok) {
    const text = `${m.out}\n${m.err}`;
    const files = overwritten(text);
    if (files.length) return { ok: false, stale: "dirty", message: inTheWay(defaultBr, "pull", files) };
    const lock = lockInTheWay(text);
    if (lock) {
      const file = lock.startsWith(`${repoPath}/`) ? lock.slice(repoPath.length + 1) : lock;
      return {
        ok: false,
        stale: "locked",
        message: `a git lock on ${defaultBr} is in the pull's way (${file}): if no git is running there, delete that file and pull again`,
      };
    }
    // diverged is a fact about the two histories, so git is asked for it: a fast-forward is also
    // refused for reasons that have nothing to do with history, and those are said in git's words
    const ancestor = await git(repoPath, "merge-base", "--is-ancestor", "HEAD", "@{upstream}");
    if (ancestor.exit === 1) {
      return {
        ok: false,
        stale: "diverged",
        message: `${defaultBr} has diverged from origin; reconcile it in a terminal`,
      };
    }
    const said = text.split("\n").find((l) => l.trim()) ?? "git gave no reason";
    return { ok: false, message: `could not fast-forward ${defaultBr}: ${said.trim().slice(0, 200)}` };
  }
  return { ok: true, moved: true, message: `pulled ${behind} commit(s) from origin` };
}

/** What the push route lands: the branch's work over the base as one commit the repo's method
 * shapes, made in the worktree as a real commit so the repo's hooks run on what reaches main
 * (plumbing would skip commit-msg and pre-commit). HEAD holds the base already (takeMainIn), so
 * no merge here can conflict. A squash of toyon's own branch is the branch itself moved onto one
 * commit, since it restarts from the base after landing anyway; an adopted branch keeps its
 * history, so its squash, like every merge commit, is made on a detached HEAD at the base and the
 * branch is switched back to on every exit, a refused hook included. `sha` is what to push. */
export async function landingCommit(
  worktreePath: string,
  branch: string,
  base: string,
  method: MergeMethod,
  message: string,
  own: boolean,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult & { sha?: string }> {
  const head = await git(worktreePath, "rev-parse", "HEAD");
  if (!head.ok) return { ok: false, message: `no HEAD to land: ${head.err.slice(0, 200)}` };
  if (method === "rebase") return { ok: true, sha: head.out, message: `${branch} as it is` };
  if (method === "squash" && own) {
    w.step(`squashing onto ${base}`);
    const r = await git(worktreePath, "reset", "--soft", base);
    if (!r.ok) return { ok: false, message: `could not squash onto ${base}: ${r.err.slice(0, 200)}` };
    const c = await w.git(worktreePath, ["commit", "-m", message]);
    if (!c.ok) {
      await git(worktreePath, "reset", "--soft", head.out);
      return stepRefused("squash commit refused", c);
    }
    const sha = await git(worktreePath, "rev-parse", "HEAD");
    return { ok: true, sha: sha.out, message: `squashed ${branch} onto ${base}` };
  }
  // The whole stretch off the branch, its commit's hooks included: the hard reset that ends it
  // would take with it whatever an agent wrote meanwhile.
  return w.moving(async () => {
    const detached = await git(worktreePath, "checkout", "-q", "--detach", base);
    if (!detached.ok) return { ok: false, message: `could not check out ${base}: ${detached.err.slice(0, 200)}` };
    try {
      if (method === "squash") {
        w.step(`squashing onto ${base}`);
        const s = await w.git(worktreePath, ["merge", "--squash", branch]);
        if (!s.ok) return stepRefused("squash refused", s);
        const c = await w.git(worktreePath, ["commit", "-m", message]);
        if (!c.ok) return stepRefused("squash commit refused", c);
      } else {
        w.step(`merging into ${base}`);
        // the subject git would write on main itself; on a detached HEAD it says "into HEAD"
        const m = await w.git(worktreePath, ["merge", "--no-ff", "-m", `Merge branch '${branch}'`, branch]);
        if (!m.ok) return stepRefused("merge refused", m);
      }
      const sha = await git(worktreePath, "rev-parse", "HEAD");
      const how = method === "squash" ? "squashed" : "merged";
      return { ok: true, sha: sha.out, message: `${how} ${branch} onto ${base}` };
    } finally {
      // a refused commit leaves the squash staged, and a refused merge leaves one in progress:
      // both go with the detached HEAD, which the tree was clean under, before the branch is back
      await git(worktreePath, "reset", "-q", "--hard");
      await git(worktreePath, "switch", "-q", branch);
    }
  });
}

/** the remote and branch main tracks: where the base is fetched from and the landing pushed to */
export async function trackedRemote(
  worktreePath: string,
  defaultBr: string,
): Promise<{ remote: string; merge: string } | null> {
  const [remote, merge] = await Promise.all([
    git(worktreePath, "config", "--get", `branch.${defaultBr}.remote`),
    git(worktreePath, "config", "--get", `branch.${defaultBr}.merge`),
  ]);
  if (!remote.ok || !remote.out || !merge.ok || !merge.out) return null;
  return { remote: remote.out, merge: merge.out };
}

/** The landing commit pushed straight to main on origin, from the worktree. `moved` is git's own
 * word for a tip origin no longer has, which the route meets by fetching and building again; a
 * hook's output is on the same pipe, and a hook that prints "rejected" about a file is not origin
 * moving. */
export async function pushLanding(
  worktreePath: string,
  sha: string,
  defaultBr: string,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult & { moved?: true }> {
  const tracked = await trackedRemote(worktreePath, defaultBr);
  if (!tracked) return { ok: false, message: `${defaultBr} tracks no remote branch to push to` };
  w.step(`pushing ${defaultBr}`);
  const p = await w.git(worktreePath, ["push", tracked.remote, `${sha}:${tracked.merge}`]);
  if (p.ok) return { ok: true, message: `pushed ${defaultBr} to ${tracked.remote}` };
  const moved = /\[rejected\]|fetch first|non-fast-forward|cannot lock ref/.test(p.err);
  return moved
    ? { ok: false, moved: true, message: `${defaultBr} on ${tracked.remote} moved while landing` }
    : stepRefused("push failed", p, 300);
}

/** A merge that failed once it had begun is still in progress and must be aborted: a conflict,
 * and as much a commit-msg or pre-merge-commit hook that turned the merge commit down, which
 * prints no conflict and leaves MERGE_HEAD all the same. Left in the main checkout, it refuses
 * every landing after it. A failure before the merge began (dirty index, unrelated histories)
 * has nothing to abort; each kind gets its own message, and a hook is named. Both streams are
 * read: git reports a conflict on stdout, and reading stderr alone left every real conflict as an
 * empty "merge failed" with the merge still in progress. */
async function mergeFailure(cwd: string, m: StepResult, conflictMessage: string): Promise<ShipResult> {
  const conflict = /CONFLICT|Automatic merge failed/.test(m.text);
  if (conflict || (await midway(cwd)) === "merge") await git(cwd, "merge", "--abort");
  if (conflict) {
    const step = rowOf(m);
    return {
      ok: false,
      conflict: "merge",
      ...(step ? { step } : {}),
      message: m.shown
        ? `${conflictMessage}; the conflicts are on the chat`
        : `${conflictMessage} (${m.text.slice(0, 200)})`,
    };
  }
  if (m.hook) return stepRefused("merge refused", m);
  return {
    ok: false,
    message: m.shown ? "merge failed: what git printed is on the chat" : `merge failed: ${m.text.slice(0, 300)}`,
  };
}

/** The base fetched, so what follows (a count, a rebase) is against origin as it is now and not
 * as of the last fetch: a branch rebased onto a stale copy keeps a commit origin's main already
 * took through a merge on GitHub, where onto the fetched one git drops it as already applied.
 * The one branch, not the whole remote: a fetch of a hot monorepo is seconds nobody pressed
 * for. Nothing to do while the base is main here. */
export async function fetchBase(
  worktreePath: string,
  repo: Pick<RepoInfo, "defaultBranch" | "base">,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult> {
  const base = baseOf(repo);
  if (!baseIsRemote(repo)) return { ok: true, message: `${base} here is the base` };
  const tracked = await trackedRemote(worktreePath, repo.defaultBranch);
  if (!tracked) return { ok: false, message: `${repo.defaultBranch} no longer tracks a branch to fetch ${base} from` };
  w.step(`fetching ${base}`);
  const f = await w.git(worktreePath, ["fetch", "--quiet", tracked.remote, tracked.merge]);
  if (!f.ok) return { ok: false, message: refused("fetch failed", f) };
  return { ok: true, message: `fetched ${base}` };
}

export interface OpenPr {
  worktreePath: string;
  branch: string;
  defaultBr: string;
  /** what the branch is counted against: main's fetched upstream (baseOf), else main here */
  base?: string;
  /** the PR's title and body: the suggested commit message when there is one */
  subject?: string;
  body?: string;
  automerge: boolean;
  /** the branch is toyon's own, rebased onto the base, as opposed to one it adopted */
  own: boolean;
  /** the method auto-merge uses; unset follows the repo's allowed methods */
  method?: MergeMethod;
  /** the repo's own command that lands the PR, run once it is open */
  mergeWith?: string;
}

/** Push the branch to origin, tracking, and never over work that is not here.
 *
 * A branch toyon owns was rebased onto main since its last push, so that push has to be forced.
 * A bare `--force-with-lease` measures against `origin/<branch>`, which every fetch moves: a
 * commit someone else pushed (a suggestion taken on GitHub) is in that ref by the next fetch, and
 * the lease then passes over it. So origin is asked where the branch stands now, and the push is
 * decided once, before any hook runs: a first push when origin has no such branch (a merged PR
 * deletes its head), a plain one when origin's tip is in this branch's history, a forced one
 * leased on that tip when the tip is this branch's own earlier work (supersedes), and none at all
 * otherwise. An adopted branch is merged with and never rebased, so its push is never forced. */
export async function pushBranch(
  worktreePath: string,
  branch: string,
  own: boolean,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult> {
  const theirs = `${branch} on origin holds commits that are not in the branch here: take them in first, then land again`;
  const tip = own ? await originTip(worktreePath, branch) : null;
  const behind = tip !== null && !(await reaches(worktreePath, tip));
  if (tip && behind && !(await supersedes(worktreePath, branch, tip))) return { ok: false, message: theirs };
  w.step(`pushing ${branch}`);
  const lease = tip && behind ? [`--force-with-lease=${branch}:${tip}`] : [];
  const push = await w.git(worktreePath, ["push", "-u", ...lease, "origin", branch]);
  if (push.ok) return { ok: true, message: `pushed ${branch}` };
  // origin moved between the read and the push, or the branch is an adopted one that was rewritten
  if (/\[rejected\]|fetch first|non-fast-forward|stale info/.test(push.err)) return { ok: false, message: theirs };
  return stepRefused("push failed", push, 300);
}

/** where the branch stands on origin right now, asked of origin itself; null when it has no such
 * branch, and when it cannot be reached, which the push that follows reports in git's own words */
async function originTip(worktreePath: string, branch: string): Promise<string | null> {
  const ref = `refs/heads/${branch}`;
  const r = await run(GIT, ["ls-remote", "origin", ref], worktreePath, NO_PROMPT);
  if (!r.ok) return null;
  // a pattern matches by its tail, so `feat` also names `x/feat`: the line is taken by its ref
  const line = r.out.split("\n").find((l) => l.split("\t")[1] === ref);
  return line?.split("\t")[0] || null;
}

/** Whether origin's tip is this branch's own earlier work, so a push over it loses nothing. Any
 * one of three says so: this clone pushed that very commit (git marks a push apart from a fetch
 * in the remote-tracking ref's reflog); the branch here once stood on it, and was rebased or
 * amended off it by this hand; or every commit origin has that the branch lacks is in the branch
 * by content, which is what a rebase leaves and holds when both reflogs have expired or the push
 * came from another machine. A commit git does not hold here answers none of them. */
async function supersedes(worktreePath: string, branch: string, tip: string): Promise<boolean> {
  const [pushed, stood, lacking] = await Promise.all([
    git(worktreePath, "reflog", "show", "--format=%H %gs", `refs/remotes/origin/${branch}`),
    git(worktreePath, "reflog", "show", "--format=%H", `refs/heads/${branch}`),
    git(worktreePath, "rev-list", "--count", "--cherry-pick", "--left-only", `${tip}...HEAD`),
  ]);
  if (pushed.ok && pushed.out.split("\n").includes(`${tip} update by push`)) return true;
  if (stood.ok && stood.out.split("\n").includes(tip)) return true;
  return lacking.ok && lacking.out === "0";
}

/** Push the branch and create a PR through gh, or hand back the compare URL where gh is not
 * around. A branch of toyon's own already on origin from an earlier push is force-pushed with
 * lease, since it was rebased since; a PR that already exists is found rather than made twice. */
export async function openPr(o: OpenPr, w: LandWatch = UNWATCHED): Promise<ShipResult> {
  const cErr = await requireClean(o.worktreePath);
  if (cErr) return cErr;
  const base = o.base ?? o.defaultBr;
  const { ahead } = await aheadBehind(o.worktreePath, base);
  if (ahead === 0) return { ok: false, message: `nothing to ship: no commits ahead of ${base}` };
  const remote = await git(o.worktreePath, "remote", "get-url", "origin");
  if (!remote.ok) return { ok: false, message: "no 'origin' remote: add one, or land by merging here" };

  const push = await pushBranch(o.worktreePath, o.branch, o.own, w);
  if (!push.ok) return push;

  w.step("creating the PR");
  const titled = o.subject ? ["--title", o.subject, "--body", o.body ?? ""] : ["--fill"];
  const created = await gh(["pr", "create", "--head", o.branch, "--base", o.defaultBr, ...titled], o.worktreePath);
  let url: string | null = null;
  if (created.ok) url = created.out.split("\n").pop()?.trim() || null;
  else if (/already exists/.test(created.err)) {
    const found = await gh(["pr", "view", o.branch, "--json", "url", "--jq", ".url"], o.worktreePath, 20_000);
    if (found.ok) url = found.out.trim() || null;
  } else if (
    /command not found|No such file|ENOENT|not logged in|gh auth login/i.test(`${created.err}\n${created.exit}`)
  ) {
    const compare = compareUrl(remote.out, o.defaultBr, o.branch);
    return compare
      ? { ok: true, url: compare, message: `pushed ${o.branch}; gh is not set up here, so the PR is yours to open` }
      : { ok: true, message: `pushed ${o.branch} to origin; gh is not set up here, so the PR is yours to open` };
  } else return { ok: false, message: `gh pr create failed: ${created.err.slice(0, 300)}` };

  const number = url ? prNumberOf(url) : null;
  if (!url || number === null) return { ok: true, message: `pushed ${o.branch}; PR created but its URL was not read` };

  // whether the base merges through a queue is read now rather than left to the poll: the land
  // word's tip and the auto-merge note say "queues" or "merges" by it
  const queue = (await viewQueue(o.worktreePath, number))?.queue === true;
  let note = "";
  let automerge = false;
  if (o.mergeWith) {
    // the PR stands whatever the command did, so a failure is a note on an opened PR and the
    // land word on it runs the command again
    const ran = await mergePrWith(o.worktreePath, { number, url }, o.mergeWith, w);
    note = ran.ok ? `; ${o.mergeWith} ran on it` : `, but ${ran.message}`;
  } else if (o.automerge) {
    const method = await ghMethod(o.worktreePath, o.method);
    const auto = method ? await gh(["pr", "merge", String(number), "--auto", `--${method}`], o.worktreePath) : null;
    // the record says auto-merge only when GitHub took it: a PR marked so offers no land word,
    // and a repo that forbids auto-merge (one running a merge queue often does) would leave the
    // row waiting on a merge nobody is going to make
    automerge = !!auto?.ok;
    note = automerge
      ? `; GitHub ${queue ? "queues" : "merges"} it when its rules allow`
      : /not allowed for this repository/i.test(auto?.err ?? "")
        ? "; auto-merge is off for this repo on GitHub, so land it once it is ready"
        : "; auto-merge could not be turned on";
  }
  return {
    ok: true,
    message: `PR #${number} opened${note}`,
    pr: {
      number,
      url,
      state: "open",
      ...(o.subject ? { title: o.subject } : {}),
      ...(automerge ? { automerge: true } : {}),
      ...(queue ? { queue } : {}),
    },
  };
}

/** Merge an open PR through gh, by the method the settings ask for or the repo allows. A base
 * branch with a merge queue takes a merge from no one: the PR joins the queue, which merges it in
 * turn by the queue's method. */
export async function mergePr(
  worktreePath: string,
  number: number,
  wanted?: MergeMethod,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult> {
  const q = await viewQueue(worktreePath, number);
  if (q?.queue) {
    // a failed entry is on its way out of the queue, not in it: the press queues it again, and
    // GitHub refuses if it has not dropped the old entry yet
    if (q.queued && q.queued !== "failed") return { ok: true, message: `PR #${number} is in the merge queue already` };
    w.step("queueing the PR");
    const r = await enqueuePr(worktreePath, q.id);
    if (!r.ok) return { ok: false, message: `could not add PR #${number} to the merge queue: ${r.err.slice(0, 300)}` };
    return { ok: true, message: `PR #${number} added to the merge queue; GitHub merges it in turn`, queued: true };
  }
  w.step("merging the PR");
  const method = await ghMethod(worktreePath, wanted);
  if (!method) return { ok: false, message: "the repo allows no merge method gh can use" };
  const r = await gh(["pr", "merge", String(number), `--${method}`], worktreePath);
  if (!r.ok) return { ok: false, message: `gh pr merge failed: ${r.err.slice(0, 300)}` };
  // the queue read failed and the base has one after all: gh turned the merge into auto-merge
  // and says so, and the PR is still open
  if (/merge queue/i.test(`${r.out}\n${r.err}`))
    return { ok: true, message: `PR #${number} joins the merge queue once GitHub's rules allow` };
  return { ok: true, message: `PR #${number} merged` };
}

/** The repo's own command in place of GitHub's merge (`land.mergeWith`): a landing tool, an admin
 * merge, a comment a bot answers. Run in the worktree with the branch pushed and the PR open, the
 * way it would be typed there, and told which PR through the environment for a command that does
 * not read it off the branch. Nothing waits on GitHub's checks first: the command is the repo's
 * answer to when a PR may land. What it did is its own business, so nothing is read off its
 * output: an exit of 0 is the PR handed over, and the poll hears of the merge. */
export async function mergePrWith(
  worktreePath: string,
  pr: { number: number; url: string },
  command: string,
  w: LandWatch = UNWATCHED,
): Promise<ShipResult> {
  w.step(`running ${command}`);
  const r = await w.sh(worktreePath, command, { TOYON_PR: String(pr.number), TOYON_PR_URL: pr.url });
  if (r.ok) return { ok: true, message: `${command} ran on PR #${pr.number}` };
  if (r.exit === "timeout") {
    const after = describeDuration(r.ceilingMs ?? STEP_TIMEOUT_MS);
    return { ok: false, message: `${command} gave up after ${after}` };
  }
  const said = r.shown ? "what it printed is on the chat" : r.text.trim().slice(-300) || `exit ${r.exit}`;
  return { ok: false, message: `${command} failed: ${said}` };
}

function compareUrl(remoteUrl: string, base: string, branch: string): string | null {
  const repo = githubRepoUrl(remoteUrl);
  if (!repo) return null;
  return `${repo}/compare/${encodeURIComponent(base)}...${encodeURIComponent(branch)}?expand=1`;
}
