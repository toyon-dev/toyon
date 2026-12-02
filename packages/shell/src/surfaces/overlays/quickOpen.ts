import type { GitFileStatus } from "@toyon/shared";

/** One ⌘P row: the path plus its uncommitted status, if any. */
export interface QuickOpenRow {
  path: string;
  status?: GitFileStatus;
}

export interface QuickOpenList {
  rows: QuickOpenRow[];
  /** number of leading rows that are uncommitted changes; a divider goes after them (empty query only) */
  changed: number;
}

/**
 * Attach uncommitted status to the worktree's file list. A file inside an untracked
 * directory (`?? src/pages/`) counts as added with no line counts; a deleted file is not
 * in the list, which is what is on disk, so it comes from the status list alone.
 */
export function withStatus(paths: string[], status: GitFileStatus[]): QuickOpenRow[] {
  const rows: QuickOpenRow[] = [];
  eachRow(paths, status, (path, s) => rows.push(s ? { path, status: s } : { path }));
  return rows;
}

/** withStatus's rows handed over one at a time, in its order: a ranking keeps fifty of what can be
 * a hundred thousand files, and does not hold a row for each. */
function eachRow(
  paths: string[],
  status: GitFileStatus[],
  visit: (path: string, status: GitFileStatus | undefined) => void,
): void {
  if (status.length === 0) {
    for (const path of paths) visit(path, undefined);
    return;
  }
  const exact = new Map(status.map((s) => [s.path, s]));
  const dirs = status.filter((s) => s.xy === "??" && s.path.endsWith("/")).map((s) => s.path);
  const listed = new Set<string>();
  for (const path of paths) {
    const own = exact.get(path);
    if (own) listed.add(path);
    visit(path, own ?? (dirs.some((d) => path.startsWith(d)) ? { path, xy: "??" } : undefined));
  }
  for (const s of status) if (!listed.has(s.path) && !s.path.endsWith("/")) visit(s.path, s);
}

/**
 * The first `limit` rows of a stable sort by `cmp`, kept in order as rows are offered. The list is
 * read once, and almost every row loses to the last one kept in a single comparison; sorting a
 * hundred thousand paths to show fifty of them is several frames on every keystroke.
 */
function top<T>(limit: number, cmp: (a: T, b: T) => number): { rows: T[]; add: (row: T) => void } {
  const rows: T[] = [];
  const add = (row: T) => {
    if (limit <= 0) return;
    // a row equal to the last one kept came after it, and a stable sort would leave it there
    if (rows.length === limit && cmp(row, rows[limit - 1]!) >= 0) return;
    let lo = 0,
      hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cmp(row, rows[mid]!) < 0) hi = mid;
      else lo = mid + 1;
    }
    rows.splice(lo, 0, row);
    if (rows.length > limit) rows.pop();
  };
  return { rows, add };
}

/**
 * A flat list read as a tree: at each level a folder's own files come before its subfolders, in
 * byte order (dotfiles, capitals, lowercase) like `git ls-files` and the files tab. Sorting the
 * whole path instead put nested files between root ones, and the picker's row cap then hid the
 * root files a person reaches for without typing (package.json, README, the settings file).
 * Folders come after files, the reverse of a tree view, because here a folder is not one row
 * but every file under it.
 */
export function treeOrder(a: string, b: string): number {
  // Read in place, with no split: this runs for every path in the worktree each time the list is
  // ranked. `seg` is where the first segment that differs starts, in both.
  const n = Math.min(a.length, b.length);
  let i = 0,
    seg = 0;
  for (; i < n; i++) {
    const c = a.charCodeAt(i);
    if (c !== b.charCodeAt(i)) break;
    if (c === 47 /* "/" */) seg = i + 1;
  }
  if (i === a.length && i === b.length) return 0;
  const aEnd = a.indexOf("/", seg),
    bEnd = b.indexOf("/", seg);
  if ((aEnd === -1) !== (bEnd === -1)) return aEnd === -1 ? -1 : 1;
  // two files or two folders: the name that ends first is a prefix of the other and sorts first
  if (i === (aEnd === -1 ? a.length : aEnd)) return -1;
  if (i === (bEnd === -1 ? b.length : bEnd)) return 1;
  return a.charCodeAt(i) < b.charCodeAt(i) ? -1 : 1;
}

/**
 * Empty query: changed files first in status order (same as the changes panel), then the
 * rest in tree order. With a query: fuzzy score, basename hits preferred, a small nudge
 * for changed files so ties break toward what the agent just touched.
 */
export function rankFiles(paths: string[], status: GitFileStatus[], query: string, limit = 50): QuickOpenList {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    const order = new Map(status.map((s, i) => [s.path, i]));
    const rank = (r: QuickOpenRow) => order.get(r.status?.path ?? "") ?? order.get(r.path) ?? Number.MAX_SAFE_INTEGER;
    const changed = top<QuickOpenRow>(limit, (a, b) => rank(a) - rank(b) || treeOrder(a.path, b.path));
    const rest = top<string>(limit, treeOrder);
    eachRow(paths, status, (path, s) => (s ? changed.add({ path, status: s }) : rest.add(path)));
    const rows = [...changed.rows, ...rest.rows.map((path) => ({ path }))].slice(0, limit);
    return { rows, changed: changed.rows.length };
  }
  const best = top<Scored<QuickOpenRow>>(limit, (a, b) => b.score - a.score || a.row.path.localeCompare(b.row.path));
  scoreFiles(paths, status, needle, (row, score) => best.add({ row, score }));
  return { rows: best.rows.map((x) => x.row), changed: 0 };
}

type Scored<R> = { row: R; score: number };

/** fuzzy over the whole path, with a bump when the last segment alone matches; 0 for no match */
function scorePath(path: string, needle: string): number {
  const lower = path.toLowerCase();
  const score = fuzzyScore(lower, needle);
  if (score <= 0) return 0;
  return fuzzyScore(lower.slice(lower.lastIndexOf("/") + 1), needle) > 0 ? score + 10 : score;
}

/** every file the needle matches, offered with its score in withStatus's order */
function scoreFiles(
  paths: string[],
  status: GitFileStatus[],
  needle: string,
  offer: (row: QuickOpenRow, score: number) => void,
): void {
  eachRow(paths, status, (path, s) => {
    const score = scorePath(path, needle);
    if (score > 0) offer(s ? { path, status: s } : { path }, s ? score + 4 : score);
  });
}

/** one row of the composer's @ menu: a file, or a folder the files imply */
export type MentionRow = { kind: "file"; path: string; status?: GitFileStatus } | { kind: "folder"; path: string };

/**
 * The @ menu's rows. Files rank as ⌘P ranks them; with a query, the folders that match rank beside
 * them, a folder below a file that matches as well, or `@src` would fill up with folders. An empty
 * query lists files only, since every folder matches it.
 */
export function rankMentions(
  paths: string[],
  folders: string[],
  status: GitFileStatus[],
  query: string,
  limit: number,
): MentionRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle)
    return rankFiles(paths, status, query, limit).rows.map((r) => ({ kind: "file", path: r.path, status: r.status }));
  const folderLast = (r: MentionRow) => (r.kind === "folder" ? 1 : 0);
  const best = top<Scored<MentionRow>>(
    limit,
    (a, b) => b.score - a.score || folderLast(a.row) - folderLast(b.row) || a.row.path.localeCompare(b.row.path),
  );
  scoreFiles(paths, status, needle, (row, score) =>
    best.add({ row: { kind: "file", path: row.path, status: row.status }, score }),
  );
  for (const path of folders) {
    const score = scorePath(path, needle);
    if (score > 0) best.add({ row: { kind: "folder", path }, score });
  }
  return best.rows.map((x) => x.row);
}

/** positions the greedy subsequence walk in fuzzyScore lands on, for highlighting; null when no match */
export function matchPositions(hay: string, needle: string): number[] | null {
  const lower = hay.toLowerCase(),
    out: number[] = [];
  let hi = 0;
  for (const ch of needle.toLowerCase()) {
    const found = lower.indexOf(ch, hi);
    if (found === -1) return null;
    out.push(found);
    hi = found + 1;
  }
  return out;
}

/** subsequence match; bonuses for consecutive hits and path-segment starts */
export function fuzzyScore(hay: string, needle: string): number {
  let score = 0,
    hi = 0,
    streak = 0;
  for (const ch of needle) {
    const found = hay.indexOf(ch, hi);
    if (found === -1) return 0;
    streak = found === hi ? streak + 1 : 1;
    score += streak + (found === 0 || hay[found - 1] === "/" || hay[found - 1] === "." ? 3 : 0);
    hi = found + 1;
  }
  return score + Math.max(0, 40 - hay.length / 4);
}

/** "src/pages/About.tsx" → ["About.tsx", "src/pages/"]; root files have an empty dir */
export function splitPath(path: string): [name: string, dir: string] {
  const i = path.lastIndexOf("/");
  return i === -1 ? [path, ""] : [path.slice(i + 1), path.slice(0, i + 1)];
}
