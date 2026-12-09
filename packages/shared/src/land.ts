// How a repo lands work on main: the route (where the work ends up) and the merge method (how the
// commits arrive). Both live under `land` in the repo's settings, since a team picks one route and
// never alternates; the defaults live here so the daemon and the setup pane never restate them.

import type { PrState, RepoInfo, ShipOp, ToyonConfig, WorktreeInfo } from "./model.ts";

/** where a landed worktree's work ends up */
export type LandRoute = "merge" | "push" | "pr";

/** how the commits arrive on main: a fast-forward, one squashed commit, or a merge commit */
export type MergeMethod = "merge" | "squash" | "rebase";

/** the routes as the setup pane lists them: named by where the work goes, so the word "merge" is
 * left to the method row, which is the one it is a choice on */
export const LAND_ROUTES: ReadonlyArray<{ id: LandRoute; name: string; description: string }> = [
  { id: "merge", name: "here", description: "onto main in this checkout; nothing is pushed" },
  {
    id: "push",
    name: "push",
    description: "onto main on origin, straight from the worktree; main here follows",
  },
  { id: "pr", name: "pull request", description: "the branch is pushed and a pull request opened on GitHub" },
];

/** the local default reads first */
export const MERGE_METHODS: ReadonlyArray<{ id: MergeMethod; name: string; description: string }> = [
  { id: "rebase", name: "rebase", description: "the commits go on main as they are, no merge commit" },
  { id: "squash", name: "squash", description: "the work becomes one commit on main" },
  { id: "merge", name: "merge commit", description: "the commits stay as they are, under one merge commit" },
];

/** who merges the PR, as the setup pane names the three answers */
export type PrMerger = "you" | "github" | "command";

/** on the PR route: who presses merge. Toyon's own word in the chat, GitHub's auto-merge, or a
 * command of the repo's own */
export const PR_MERGERS: ReadonlyArray<{ id: PrMerger; name: string; description: string }> = [
  { id: "you", name: "you merge it", description: "the chat offers merge once GitHub would take the PR" },
  {
    id: "github",
    name: "GitHub merges it",
    description:
      "auto-merge: GitHub merges the PR itself once its rules allow (checks, reviewers, or nothing); where main has a merge queue, it queues the PR instead",
  },
  {
    id: "command",
    name: "a command merges it",
    description:
      "your own command lands the PR as soon as it is open, without waiting on GitHub's checks: a landing tool, an admin merge",
  },
];

export const DEFAULT_LAND_ROUTE: LandRoute = "merge";
/** The local default: a landing takes main into the branch first, so the branch is a fast-forward
 * of main by then and a merge commit over it would reconcile nothing. A repo that names no method
 * is held to it less strictly than one that wrote `rebase`: a branch holding a merge lands under
 * a merge commit rather than being refused. On GitHub the repo's own allowed methods decide when
 * none is set. */
export const DEFAULT_MERGE_METHOD: MergeMethod = "rebase";

export interface LandPolicy {
  land: LandRoute;
  /** pr only: GitHub merges the PR itself once its rules allow */
  automerge: boolean;
  /** pr only: the repo's own command lands the PR, in place of GitHub's merge */
  mergeWith?: string;
  /** unset means the local default locally (a fast-forward, or a merge commit for a branch that
   * holds a merge), and the repo's allowed methods on GitHub */
  merge?: MergeMethod;
}

/** The method the setup pane writes for a pick, or nothing where the file says it by saying
 * nothing. On a local route the default leaves the file, unless the file names it already: a
 * written `rebase` refuses a branch that holds a merge where unset lands it under a merge commit,
 * and saving the pane must not loosen that. On the PR route unset means the repo's allowed
 * methods (the pick "default"), so any method picked there is written. */
export function methodToWrite(
  route: LandRoute,
  pick: MergeMethod | "default",
  onFile: MergeMethod | undefined,
): MergeMethod | undefined {
  if (pick === "default") return undefined;
  return route !== "pr" && pick === DEFAULT_MERGE_METHOD && onFile !== pick ? undefined : pick;
}

/** the route and method a repo lands by, defaults filled in */
export function landPolicy(config: Pick<ToyonConfig, "land">): LandPolicy {
  const land = config.land?.route ?? DEFAULT_LAND_ROUTE;
  return {
    land,
    automerge: land === "pr" && config.land?.automerge === true,
    ...(land === "pr" && config.land?.mergeWith?.trim() ? { mergeWith: config.land.mergeWith.trim() } : {}),
    ...(config.land?.method ? { merge: config.land.method } : {}),
  };
}

/** The ref a repo's worktrees are measured against, born from, synced onto and landed onto. The
 * route decides it, since the route already says where work ends up: main here on the merge
 * route; main's upstream on the push and PR routes, where origin's main is what the work has to
 * reach, so a main checkout that is dirty or on another branch can hide nothing from a row and
 * block nothing. A repo with no upstream is its own base whatever the route. */
export function baseOf(repo: Pick<RepoInfo, "defaultBranch" | "base">): string {
  return repo.base ?? repo.defaultBranch;
}

/** the base is origin's copy of main, as of the last fetch, rather than the checkout here */
export function baseIsRemote(repo: Pick<RepoInfo, "defaultBranch" | "base">): boolean {
  return repo.base !== undefined && repo.base !== repo.defaultBranch;
}

/** what a row's git says, for the landed rule: where HEAD is, and how many commits it holds that
 * the base lacks */
export interface LandedFacts {
  head: string;
  ahead: number;
}

type Landed = Pick<WorktreeInfo, "lands" | "pr">;

/** A row is landed when the base has its work: a recorded landing and no commit since that
 * landing's tip. HEAD is the tip itself (an adopted branch after a squash on GitHub keeps its
 * commits, and several squashed into one match no patch on the base, so they read as ahead for
 * good; a branch whose restart from the base git refused stays on
 * it) or sits on the base (a branch toyon owns, restarted from it). Uncommitted files do not
 * count: the work is on the base whatever is left in the tree, and what is left is either new work
 * (the counts say so, and the box offers to land it) or something to discard; neither takes the
 * landed work back off the base. One rule for every path that lands, and never inferred from an
 * ahead count alone. */
export function landedNow(wt: Landed, f: LandedFacts): boolean {
  const last = wt.lands?.at(-1);
  return !!last && (f.head === last.tip || f.ahead === 0);
}

/** The fact that held the landed mark back, as the landed row says it, or nothing when the row is
 * landed. Read right after a landing, where the work is on the base and the mark is expected, so
 * whatever stood in the way is worth saying: the landing succeeded and the row would not show it.
 * Each clause names one of the rule's terms, so the two cannot part. */
export function notLandedWhy(wt: Landed, f: LandedFacts, base: string): string | undefined {
  if (landedNow(wt, f)) return undefined;
  if (!wt.lands?.at(-1)) return "no landing went on the record";
  return `the branch holds ${f.ahead === 1 ? "a commit" : `${f.ahead} commits`} ${base} lacks`;
}

/** the row went on past its last landing: commits over the tip that the base lacks, which is
 * new work rather than the landed work still sitting there */
export function movedPastLand(wt: Landed, f: LandedFacts): boolean {
  const last = wt.lands?.at(-1);
  return !!last && f.head !== last.tip && f.ahead > 0;
}

/** the PR the row carries has been landed: a recorded landing names it. What a merged PR is
 * gated on, so a tree dirtied after the merge never lands it twice. */
export function prTaken(wt: Landed): boolean {
  return !!wt.pr && (wt.lands ?? []).some((l) => l.pr === wt.pr?.number);
}

/** The row carries a PR whose landing is still to come: open or merged, and on no landing yet.
 * Work of such a row found on the base is that PR's to record: a merge that kept the hashes puts
 * the commits there before the merge is heard of, and a landing recorded for them with no PR
 * behind it would leave the PR to be recorded again. A closed PR lands nothing, so work that
 * reached the base past one got there by hand. */
export function prPending(wt: Landed): boolean {
  return !!wt.pr && wt.pr.state !== "closed" && !prTaken(wt);
}

/** The step that brings main here up to origin's, as the row's line names it: the daemon says it
 * on a press, and the shell says it for a merged PR landed with nobody pressing, where the op
 * names no steps and this is the one that takes the time. */
export function pullStep(defaultBranch: string): string {
  return `pulling ${defaultBranch} from origin`;
}

/** a landing op as a sentence names it: "a land is already running here" */
export function shipNoun(op: ShipOp): string {
  return { land: "a land", commit: "a commit", "sync-main": "a sync", "pull-main": "a pull" }[op];
}

type Standing = Landed & Pick<WorktreeInfo, "landed">;

/** The row as the shell reads it: the daemon's landed mark holds through uncommitted files, since
 * the landed work stays on the base whatever is left in the tree, but what is left is work to
 * land or discard, so a row with files counted is read as not landed. One reading for every
 * place the word and the PR are derived from, so the composer, the rail and the changes tab
 * cannot part: a merged PR behind a dirty tree is history on all three, and the press that
 * commits and opens a new PR says so. */
export function standingOf<T extends Standing>(wt: T, dirty: number | undefined): T {
  return wt.landed && (dirty ?? 0) > 0 ? { ...wt, landed: false } : wt;
}

/** The PR the row still shows and acts on. A merged PR a landing has taken stays on the record
 * until a commit moves past it, so an edit undone brings the landed row back with its link; but
 * while the row is not landed, new work has begun over it and the PR is history: the foot offers
 * no view of it, the rail says nothing about it, and the next press opens a new one. A merged PR
 * no landing has taken yet still stands, since the next press is what lands it. */
export function prStanding(wt: Standing): PrState | undefined {
  return prTaken(wt) && !wt.landed ? undefined : wt.pr;
}

/** The word on the press that puts work on main: "land", on every route, so one word means one
 * thing. The one press that does not is creating the PR on the PR route, before a PR exists (or
 * after the last one closed or was landed and left behind), so that press says so; once the PR
 * exists, landing it is landing. "create", not "open": open reads as opening the PR's page.
 * Where the repo's own command lands the PR as it opens (`mergeWith`), that press lands too. */
export function landWord(policy: Pick<LandPolicy, "land" | "mergeWith">, wt: Standing): "land" | "create pr" {
  const pr = prStanding(wt);
  return policy.land === "pr" && !policy.mergeWith && (!pr || pr.state === "closed") ? "create pr" : "land";
}

/** what the one land verb does here, for its tooltip and its menu row */
export function describeLand(policy: LandPolicy, defaultBranch = "main"): string {
  // the local routes name their method, since a rebase never merges anything
  const how = { merge: "merge into", squash: "squash onto", rebase: "rebase onto" }[
    policy.merge ?? DEFAULT_MERGE_METHOD
  ];
  switch (policy.land) {
    case "merge":
      return `Commit and ${how} ${defaultBranch} here`;
    case "push":
      return `Commit, ${how} ${defaultBranch} on origin and push it`;
    case "pr":
      if (policy.mergeWith) return `Commit, push the branch, create a PR and land it with ${policy.mergeWith}`;
      return policy.automerge
        ? "Commit, push the branch and create a PR that GitHub merges when its rules allow"
        : "Commit, push the branch and create a PR";
  }
}
