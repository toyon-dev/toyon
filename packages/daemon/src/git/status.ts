// Working-tree and branch state: porcelain parsing, line counts, changed ranges, ahead/behind.
// The parsers are pure; the functions around them shell out through git/exec.

import { join } from "node:path";
import type { GitFileStatus } from "@toyon/shared";
import { GIT, git, gitRaw, nulSplit, run, SAVES_INDEX } from "./exec.ts";

/** The tree's content in one string: HEAD, a hash of the whole diff against it, and a hash of
 * each untracked file. A landing verdict is written against this and retired when it no longer
 * matches. Exact, since the verdict and the message were written about these bytes, and cheap
 * enough to take on every status read: the diff is what the changes panel already draws. */
export async function treeFingerprint(
  worktreePath: string,
  read?: Pick<StatusRead, "files" | "folded">,
): Promise<string> {
  // the untracked files come from a status, the caller's own when it has just read one: a listing
  // of its own (`ls-files --others`) walks every directory of the tree each time it is asked
  const [head, diff, entries] = await Promise.all([
    git(worktreePath, "rev-parse", "HEAD"),
    gitRaw(worktreePath, "diff", "HEAD", "--no-renames"),
    read ?? statusEntries(worktreePath),
  ]);
  const others = await Promise.all(
    untrackedOnDisk(entries).map(async (p) => {
      try {
        const f = Bun.file(join(worktreePath, p));
        // a dumped database or a video is its size, not its bytes
        const body = f.size > 2_000_000 ? String(f.size) : Bun.hash(await f.arrayBuffer()).toString(36);
        return `${p}:${body}`;
      } catch {
        // gone between the listing and the read: its absence is the fact
        return `${p}:-`;
      }
    }),
  );
  return `${head.out}:${Bun.hash(diff.out).toString(36)}:${Bun.hash(others.join("\n")).toString(36)}`;
}

/** `only` narrows the status to those exact paths: a question about one file should not walk the tree */
export async function statusFiles(worktreePath: string, ...only: string[]): Promise<GitFileStatus[]> {
  return (await readStatus(worktreePath, only)).files;
}

/** where HEAD stands, as the status's branch header says it */
export interface Head {
  /** the commit; absent in a repo with no commit yet */
  head?: string;
  /** the branch checked out, one with no commit yet included; absent when HEAD is detached */
  branch?: string;
}

/** what one status call says: the entries, the paths that `foldDropped` read against HEAD (their
 * counts are already on the entry, and a diff over the index would report each as a whole file
 * deleted), and where HEAD stands */
export interface StatusRead extends Head {
  files: GitFileStatus[];
  folded: Set<string>;
}

/** every file on disk that the index does not hold, sorted: the untracked entries and the paths
 * the fold took out of them */
function untrackedOnDisk(read: Pick<StatusRead, "files" | "folded">): string[] {
  return [...read.files.filter((f) => f.xy === "??").map((f) => f.path), ...read.folded].sort();
}

/**
 * How a whole-tree status asks for untracked files. Every reader here needs each file by its own
 * path: the default answer folds a wholly untracked directory into one `dir/` entry, which is not
 * a path the panel can diff, count lines for or discard. `-uall` says each file, but git keeps its
 * untracked cache in the mode `status.showUntrackedFiles` names and walks every directory of the
 * tree, matching each path against the ignore rules, for a request in any other mode. On a tree of
 * 660k files that walk is the whole cost of a read. So the status asks in the repo's own mode,
 * the one the cache was saved in by the person's own `git status`, and the directories a default
 * answer folds are listed on their own afterwards (expandDirs). Forcing the mode with `-c` would
 * not do: the cache would be rebuilt for it on every read, and thrown away again by the next
 * plain `git status` in a terminal.
 */
async function untrackedFlag(worktreePath: string): Promise<"-uall" | "-unormal"> {
  const known = modes.get(worktreePath);
  if (known && Date.now() - known.at < MODE_TTL_MS) return known.flag;
  // git compares the value as written, so `All` is not `all` to the cache either
  const flag = git(worktreePath, "config", "--get", "status.showUntrackedFiles").then((r) =>
    r.out === "all" ? "-uall" : "-unormal",
  );
  modes.set(worktreePath, { flag, at: Date.now() });
  return flag;
}

/** How long a repo's mode is taken as read, so a status is one process and not two. A setting
 * changed inside the window costs slow reads until it lapses, never a wrong one: both modes end in
 * the same list. */
const MODE_TTL_MS = 60_000;
const modes = new Map<string, { flag: Promise<"-uall" | "-unormal">; at: number }>();

/** Past this many untracked directories one listing of the whole tree is asked for instead: each
 * is an argument, and a tree with thousands of them would outgrow what a command line may carry. */
const EXPAND_DIRS_MAX = 100;

/** The entries with each untracked directory replaced by the files in it, in the order `-uall`
 * gives them. The listing is confined to those directories, so it costs what they hold and not
 * what the tree holds. A repository nested in the tree stays the one `dir/` entry git gives it
 * either way. */
async function expandDirs(worktreePath: string, entries: GitFileStatus[]): Promise<GitFileStatus[]> {
  const dirs = entries.filter((f) => f.xy === "??" && f.path.endsWith("/")).map((f) => f.path);
  if (dirs.length === 0) return entries;
  const scoped = dirs.length <= EXPAND_DIRS_MAX;
  const list = ["ls-files", "-z", "--others", "--exclude-standard"];
  const r = scoped
    ? await gitRaw(worktreePath, "--literal-pathspecs", ...list, "--", ...dirs)
    : await gitRaw(worktreePath, ...list);
  if (!r.ok) throw new Error(`git ls-files failed: ${r.err}`);
  const listed = nulSplit(r.out);
  // the whole tree's listing is every untracked entry, and a status writes those last
  if (!scoped) return [...entries.filter((f) => f.xy !== "??"), ...listed.map((path) => ({ xy: "??", path }))];
  const under = new Map<string, GitFileStatus[]>(dirs.map((d) => [d, []]));
  for (const path of listed) {
    for (let i = path.indexOf("/"); i !== -1; i = path.indexOf("/", i + 1)) {
      const dir = under.get(path.slice(0, i + 1));
      if (!dir) continue;
      dir.push({ xy: "??", path });
      break;
    }
  }
  return entries.flatMap((f) => (f.xy === "??" ? (under.get(f.path) ?? [f]) : [f]));
}

async function readStatus(worktreePath: string, only: string[], save = false): Promise<StatusRead> {
  // --branch, so the process that reads the tree also says the commit and the branch: a core read
  // wants both every time, and each asked on its own is a process of its own. --no-ahead-behind,
  // because the branch header otherwise walks the history to count against the upstream, a number
  // nobody here reads. Literal pathspecs, so a file named with a `*` is that file and not a glob.
  const args = (flag: string) => ["status", "--porcelain=v2", "-z", flag, "--branch", "--no-ahead-behind"];
  // a status of named paths never reads the untracked cache and walks no further than they reach,
  // so it can ask for every file outright
  const flag = only.length ? "-uall" : await untrackedFlag(worktreePath);
  const r = only.length
    ? await run(GIT, ["--literal-pathspecs", ...args(flag), "--", ...only], worktreePath)
    : await run(GIT, args(flag), worktreePath, save ? SAVES_INDEX : undefined);
  if (!r.ok) throw new Error(`git status failed: ${r.err}`);
  const { files: read, ...at } = parsePorcelain(r.rawOut);
  const entries = flag === "-uall" ? read : await expandDirs(worktreePath, read);
  const { files, dropped } = foldDropped(entries);
  if (dropped.length === 0) return { files, folded: new Set(), ...at };
  const counts = new Map(
    await Promise.all(dropped.map(async (p) => [p, await diskAgainstHead(worktreePath, p)] as const)),
  );
  return {
    // bytes that match HEAD are no change at all once `add -A` has put the file back
    files: files.filter((f) => counts.get(f.path) !== null).map((f) => ({ ...f, ...(counts.get(f.path) ?? {}) })),
    folded: new Set(dropped),
    ...at,
  };
}

/** Porcelain lists a path twice when the index has dropped a file that is still on disk (`git rm
 * --cached`, or a `git rm` followed by writing the file again): once as deleted, once as
 * untracked. The panel draws one row per path, and the tool commits with `add -A`, which records
 * that state as one modification against HEAD. One entry, then, and `dropped` names them so the
 * reader can count them against HEAD rather than the index. */
export function foldDropped(entries: GitFileStatus[]): { files: GitFileStatus[]; dropped: string[] } {
  const untracked = new Set(entries.filter((f) => f.xy === "??").map((f) => f.path));
  const dropped = entries.filter((f) => f.xy === "D " && untracked.has(f.path)).map((f) => f.path);
  if (dropped.length === 0) return { files: entries, dropped };
  const set = new Set(dropped);
  return {
    files: entries
      .filter((f) => !(f.xy === "??" && set.has(f.path)))
      .map((f) => (f.xy === "D " && set.has(f.path) ? { ...f, xy: " M" } : f)),
    dropped,
  };
}

/** Line counts of the file on disk against HEAD's copy, for a path the index no longer holds:
 * git's blob-against-file form reads the working tree without going through the index. Null when
 * the two match. A failed read (git too old for `--end-of-options`, no such path at HEAD) leaves
 * the row uncounted rather than dropped. */
async function diskAgainstHead(worktreePath: string, file: string): Promise<LineCounts | null> {
  const r = await gitRaw(worktreePath, "diff", "--numstat", "-z", "--end-of-options", `HEAD:${file}`, file);
  if (!r.ok) return {};
  if (!r.out) return null;
  const [counts] = parseNumstat(r.out).values();
  return counts ?? {};
}

/** how many space-separated fields come before the path, by the record's first letter: an
 * ordinary change, a rename or copy, an unmerged path. The path is the rest, spaces and all. */
const FIELDS_BEFORE_PATH: Record<string, number> = { "1": 8, "2": 9, u: 10 };

/** where the text after `record`'s first `n` space-separated fields starts; -1 when it has fewer */
function afterFields(record: string, n: number): number {
  let at = 0;
  for (let i = 0; i < n; i++) {
    at = record.indexOf(" ", at) + 1;
    if (at === 0) return -1;
  }
  return at;
}

/** `git status --porcelain=v2 -z` → entries, and the commit and branch when `--branch` was asked
 * for. `-z`, because without it git quotes a name that holds anything past ASCII and escapes its
 * bytes in octal, and a name is then whatever the unquoting made of it. The two status letters
 * are given in the short format's spelling, a space where v2 prints a dot and `??` for an
 * untracked file, since that is the form every reader of `xy` matches on. A rename or copy is two
 * records, the new path and then the old one, and reports the NEW path: that is the file that
 * exists on disk, and what read-file / discard act on. */
export function parsePorcelain(out: string): Head & { files: GitFileStatus[] } {
  const files: GitFileStatus[] = [];
  const at: Head = {};
  const records = out.split("\0");
  for (let i = 0; i < records.length; i++) {
    const record = records[i] ?? "";
    const kind = record[0] ?? "";
    if (kind === "#") {
      // git writes a word in brackets where there is no value: `(initial)` before the first
      // commit, `(detached)` with no branch checked out. A branch of that very name reads as none.
      const [, key, value] = record.split(" ");
      if (key === "branch.oid" && value !== "(initial)") at.head = value;
      else if (key === "branch.head" && value !== "(detached)") at.branch = value;
      continue;
    }
    if (kind === "?") {
      files.push({ xy: "??", path: record.slice(2) });
      continue;
    }
    const start = afterFields(record, FIELDS_BEFORE_PATH[kind] ?? 0);
    if (start <= 0) continue;
    files.push({ xy: record.slice(2, 4).replaceAll(".", " "), path: record.slice(start) });
    // the old path follows as a record of its own, with nothing in front of it
    if (kind === "2") i++;
  }
  return { files, ...at };
}

/** File content at merge-base with the default branch (empty string for new files). */
export async function fileBefore(worktreePath: string, defaultBr: string, file: string): Promise<string> {
  const base = await git(worktreePath, "merge-base", "HEAD", defaultBr);
  const ref = base.ok && base.out ? base.out : "HEAD";
  // untrimmed: the editor compares this against the file on disk, and a trimmed final newline drew
  // an added empty line at the end of every diff, and one on a file with no changes at all
  const r = await gitRaw(worktreePath, "show", `${ref}:${file}`);
  return r.ok ? r.out : "";
}

/** File content as one commit holds it (empty string where it holds none). */
export async function fileAt(worktreePath: string, commit: string, file: string): Promise<string> {
  // untrimmed, as fileBefore is and for its reason
  const r = await gitRaw(worktreePath, "show", `${commit}:${file}`);
  return r.ok ? r.out : "";
}

export type LineCounts = Pick<GitFileStatus, "add" | "del">;

/** `--numstat -z` output → counts by path, whichever command produced it. Binary files map to {}.
 * A record is `add<TAB>del<TAB>path`; a rename leaves the path empty and gives the old and the new
 * one as the two records after it, and is counted under the new. */
export function parseNumstat(out: string): Map<string, LineCounts> {
  const counts = new Map<string, LineCounts>();
  const records = out.split("\0");
  for (let i = 0; i < records.length; i++) {
    const [a, d, ...rest] = (records[i] ?? "").split("\t");
    if (d === undefined) continue;
    let path = rest.join("\t");
    if (!path) {
      path = records[i + 2] ?? "";
      i += 2;
    }
    if (!path) continue;
    counts.set(path, a === "-" || d === "-" ? {} : { add: Number(a), del: Number(d) });
  }
  return counts;
}

/** `--name-status -z` output → one-letter status and path. A record is the status, the next the
 * path; a rename or copy (`R100`) carries the old path and then the new, and reports the new. */
export function parseNameStatus(out: string): Array<{ status: string; path: string }> {
  const files: Array<{ status: string; path: string }> = [];
  const records = out.split("\0");
  for (let i = 0; i + 1 < records.length; i += 2) {
    const status = (records[i] ?? "").slice(0, 1);
    if (status === "R" || status === "C") i++;
    const path = records[i + 1] ?? "";
    if (status && path) files.push({ status, path });
  }
  return files;
}

/** `git diff --numstat` for the given range, keyed by path. */
async function numstat(worktreePath: string, ...range: string[]): Promise<Map<string, LineCounts>> {
  const r = await gitRaw(worktreePath, "diff", "--numstat", "-z", "--no-renames", ...range);
  return r.ok ? parseNumstat(r.out) : new Map<string, LineCounts>();
}

/** Line count of an untracked file (all insertions). Undefined for binaries and directories, and
 * for a file the call's byte budget cannot take: the bytes are read in full to count them, and
 * a push that read a gigabyte of build output held the event loop while it scanned. */
async function untrackedLines(worktreePath: string, file: string, budget: { left: number }): Promise<LineCounts> {
  try {
    const f = Bun.file(join(worktreePath, file));
    // a dumped database or a video is not something to count lines in
    if (f.size > 2_000_000 || f.size > budget.left) return {};
    budget.left -= f.size;
    const buf = new Uint8Array(await f.arrayBuffer());
    if (buf.subarray(0, 8000).includes(0)) return {};
    if (buf.length === 0) return { add: 0, del: 0 };
    // indexOf runs the scan in native code: a byte-at-a-time loop cost 23 ms per 2 MB
    let n = 0;
    for (let i = buf.indexOf(10); i !== -1; i = buf.indexOf(10, i + 1)) n++;
    if (buf[buf.length - 1] !== 10) n++;
    return { add: n, del: 0 };
  } catch {
    return {};
  }
}

/** Untracked files whose lines are counted. Counting means reading every one of them, and past
 * this many the list is a tree to scroll rather than a diff to read. A worktree whose branch never
 * committed the project's .gitignore lists every file of its node_modules, which is tens of
 * thousands of reads on every status push. */
const MAX_UNTRACKED_COUNTED = 500;

/** how many bytes of untracked files one count may read in all: five hundred files under the
 * size cap could still be a gigabyte, and the loop has to stay answerable while they are read */
export const UNTRACKED_BYTES_MAX = 16 * 1024 * 1024;

/** the uncommitted files as path and status, the paths folded against HEAD and where HEAD stands
 * (readStatus), for a reader that counts their lines later or not at all. `save` lets git write
 * the index back when the read is done, holding `.git/index.lock` for as long as the read takes
 * (git/exec.ts SAVES_INDEX). */
export function statusEntries(worktreePath: string, opts: { save?: boolean } = {}): Promise<StatusRead> {
  return readStatus(worktreePath, [], opts.save);
}

/** The +/- counts for a status already read, by path. A folded path carries its counts on the
 * entry already; the tracked ones come from one numstat against HEAD; the untracked are read
 * from disk one at a time, so a hundred of them do not open at once, within the byte budget. */
export async function countEntries(
  worktreePath: string,
  files: GitFileStatus[],
  folded: Set<string>,
  bytesMax = UNTRACKED_BYTES_MAX,
): Promise<Map<string, LineCounts>> {
  const out = new Map<string, LineCounts>();
  if (files.length === 0) return out;
  const tracked = files.some((f) => f.xy !== "??" && !folded.has(f.path));
  const counts = tracked ? await numstat(worktreePath, "HEAD") : new Map<string, LineCounts>();
  const untracked = files.filter((f) => f.xy === "??");
  const countUntracked = untracked.length <= MAX_UNTRACKED_COUNTED;
  const budget = { left: bytesMax };
  for (const f of files) {
    if (folded.has(f.path)) {
      if (f.add !== undefined || f.del !== undefined) out.set(f.path, { add: f.add, del: f.del });
      continue;
    }
    if (f.xy !== "??") {
      const c = counts.get(f.path);
      if (c) out.set(f.path, c);
      continue;
    }
    if (!countUntracked) continue;
    const c = await untrackedLines(worktreePath, f.path, budget);
    if (c.add !== undefined) out.set(f.path, c);
  }
  return out;
}

/** Uncommitted files with +/- line counts vs HEAD (staged and unstaged combined). */
export async function statusFilesWithCounts(worktreePath: string): Promise<GitFileStatus[]> {
  const { files, folded } = await statusEntries(worktreePath);
  const counts = await countEntries(worktreePath, files, folded);
  return files.map((f) => ({ ...f, ...(counts.get(f.path) ?? {}) }));
}

/** Files changed between merge-base with main and HEAD (committed, not yet landed). */
export async function committedFiles(worktreePath: string, defaultBr: string): Promise<GitFileStatus[]> {
  const base = await git(worktreePath, "merge-base", "HEAD", defaultBr);
  if (!base.ok || !base.out) return [];
  return filesBetween(worktreePath, base.out, "HEAD");
}

/** Files changed from one commit to another, with +/- counts. */
export async function filesBetween(cwd: string, from: string, to: string): Promise<GitFileStatus[]> {
  const r = await gitRaw(cwd, "diff", "--name-status", "-z", from, to);
  if (!r.ok || !r.out) return [];
  const counts = await numstat(cwd, from, to);
  return parseNameStatus(r.out).map(({ status, path }) => ({ xy: `${status} `, path, ...(counts.get(path) ?? {}) }));
}

/** Changed line ranges (new-file numbering) for one file vs merge-base with main,
 * including uncommitted work. Untracked files return one open-ended range. */
export async function changedRanges(
  worktreePath: string,
  defaultBr: string,
  file: string,
): Promise<Array<[number, number]>> {
  const { files, folded } = await readStatus(worktreePath, [file]);
  const status = files.find((f) => f.path === file);
  if (status?.xy === "??") return [[1, 1_000_000]];
  const base = await git(worktreePath, "merge-base", "HEAD", defaultBr);
  const ref = base.ok && base.out ? base.out : "HEAD";
  // a file the index dropped is read from disk against the base's copy, as its counts are; one the
  // base never had is new from its first line, as an untracked file is
  const r = folded.has(file)
    ? await git(worktreePath, "diff", "-U0", "--end-of-options", `${ref}:${file}`, file)
    : await git(worktreePath, "diff", "-U0", ref, "--", file);
  if (!r.ok) return folded.has(file) ? [[1, 1_000_000]] : [];
  const ranges: Array<[number, number]> = [];
  for (const m of r.out.matchAll(/^@@ [^+]*\+(\d+)(?:,(\d+))? @@/gm)) {
    const start = Number(m[1]);
    const count = m[2] === undefined ? 1 : Number(m[2]);
    if (count > 0) ranges.push([start, start + count - 1]);
  }
  return ranges;
}

/** nothing tracked at HEAD. Asked only after `git status` came back empty, so this is the one
 * call that separates a clean tree from a repo with nothing in it yet. Non-recursive on purpose:
 * a real project lists its top level and stops there. An unborn HEAD fails the call, and that
 * repo is empty too. */
export async function treeEmpty(worktreePath: string): Promise<boolean> {
  const r = await git(worktreePath, "ls-tree", "--name-only", "HEAD");
  return !r.ok || r.out === "";
}

/** whether git holds `rel` in the index: a file the team has, as opposed to one only on disk */
export async function isTracked(worktreePath: string, rel: string): Promise<boolean> {
  return (await git(worktreePath, "ls-files", "--error-unmatch", "--", rel)).ok;
}

/** how far HEAD trails its upstream as of the last fetch; null when the branch has none */
export async function behindUpstream(worktreePath: string): Promise<number | null> {
  const r = await git(worktreePath, "rev-list", "--count", "HEAD..@{upstream}");
  return r.ok ? Number(r.out) || 0 : null;
}

/** the commits here that origin's copy of the branch lacks: what an open PR is missing. The
 * upstream answers first; a branch toyon pushed always has one. A branch pushed by hand without
 * -u has none, and its PR still stands on origin/<branch>, so that ref answers next: read as
 * null, the count stood in for zero and the box said the PR had everything. Null when neither
 * names a ref. */
export async function aheadUpstream(worktreePath: string, branch?: string): Promise<number | null> {
  const r = await git(worktreePath, "rev-list", "--count", "@{upstream}..HEAD");
  if (r.ok) return Number(r.out) || 0;
  if (!branch) return null;
  const o = await git(worktreePath, "rev-list", "--count", `origin/${branch}..HEAD`);
  return o.ok ? Number(o.out) || 0 : null;
}

/** where origin's copy of the branch stands as of the last push or fetch, by the upstream first
 * and the ref under origin next, as aheadUpstream reads it; null when the branch was never pushed */
export async function remoteHead(worktreePath: string, branch: string): Promise<string | null> {
  const up = await git(worktreePath, "rev-parse", "--verify", "--quiet", `${branch}@{upstream}`);
  if (up.ok && up.out) return up.out;
  const o = await git(worktreePath, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`);
  return o.ok && o.out ? o.out : null;
}

/** whether `sha` is in HEAD's own history (HEAD itself included); a commit git does not hold is not */
export async function reaches(worktreePath: string, sha: string): Promise<boolean> {
  return (await git(worktreePath, "merge-base", "--is-ancestor", sha, "HEAD")).ok;
}

/** The commits HEAD holds that `base` lacks, or null when git could not say. For a caller that
 * reads zero as "the base has this work": aheadBehind folds a count that failed into zero, which
 * there would land nothing and call it done. */
export async function aheadOf(worktreePath: string, base: string): Promise<number | null> {
  const r = await git(worktreePath, "rev-list", "--count", `${base}..HEAD`);
  const n = r.ok ? Number(r.out) : Number.NaN;
  return Number.isInteger(n) ? n : null;
}

/** rev-list's arguments for the commits HEAD holds whose change `base` lacks. By patch and not by
 * sha: a commit that reached the base under another sha (a rebase, a cherry-pick, a history
 * re-dated or reworded) is not work the branch still holds, and a count that says it is keeps a
 * finished row open for good. git skips the comparison when either side is empty, so a branch
 * level with its base or not behind it pays nothing. A merge has no patch and always counts. */
export const ownCommits = (base: string, head = "HEAD"): string[] => [
  "--cherry-pick",
  "--right-only",
  `${base}...${head}`,
];

/** `ahead` is the branch's own work (`ownCommits`); `behind` is every commit the base has that
 * HEAD does not reach, by sha, since that is what a rebase has to walk. */
export async function aheadBehind(worktreePath: string, defaultBr: string): Promise<{ ahead: number; behind: number }> {
  const { ahead, behind } = await aheadBehindAt(worktreePath, defaultBr, "HEAD");
  return { ahead, behind };
}

/** aheadBehind for a reader that keeps the answer. `head` is the commit counted from, so the
 * answer is for that commit whatever HEAD does while git counts, and `ok` is false when either
 * count failed and its zero is git not saying rather than a number. */
export async function aheadBehindAt(
  worktreePath: string,
  base: string,
  head: string,
): Promise<{ ahead: number; behind: number; ok: boolean }> {
  const [a, b] = await Promise.all([
    git(worktreePath, "rev-list", "--count", ...ownCommits(base, head)),
    git(worktreePath, "rev-list", "--count", `${head}..${base}`),
  ]);
  return { ahead: Number(a.out) || 0, behind: Number(b.out) || 0, ok: a.ok && b.ok };
}
