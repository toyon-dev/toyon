// The program a content search runs. ripgrep where its binary is installed for this platform:
// matching a case-insensitive literal costs it a fraction of what it costs git grep, and it reads
// stretches of the tree side by side. git grep everywhere else, over the same files.

import { dirname, join } from "node:path";
import type { SearchHit } from "@toyon/shared";
import { log } from "../core/log.ts";
import { GIT, git, nulSplit, run, runRows } from "../git/exec.ts";
import { rgScanner } from "./ripgrep.ts";

export interface ScanRequest {
  /** a fixed string, matched without regard to case */
  query: string;
  /** the most rows one file gives */
  perFile: number;
  /** rows after which the reader has certainly stopped, so a stretch of the tree read ahead of
   * its turn holds no more than this */
  enough: number;
  /** the checkout's submodules, which are not its files and are not read */
  submodules: string[];
  signal: AbortSignal;
  /** every hit in path order, a file's together and in line order; false ends the scan */
  onHit: (hit: SearchHit) => boolean | undefined;
}

export interface Scanner {
  /** the program it runs */
  cmd: string;
  /** Searches tracked and untracked (not ignored) files, binary ones left out. Ends when the tree
   * is read, when `onHit` answers false, or when the signal aborts. */
  scan: (cwd: string, req: ScanRequest) => Promise<void>;
}

/** a `git grep -n -z` row: path, NUL, line number, NUL, the line as written (the element ranking
 * reads it whole; the palette cuts it to show) */
export function parseGrepRow(row: string): SearchHit | null {
  const a = row.indexOf("\0");
  if (a < 0) return null;
  const b = row.indexOf("\0", a + 1);
  if (b < 0) return null;
  const line = Number(row.slice(a + 1, b));
  if (!Number.isInteger(line) || line < 1) return null;
  return { path: row.slice(0, a), line, text: row.slice(b + 1) };
}

/** a scanner that is one command printing its hits in order, a row each */
export function rowScanner(
  cmd: string,
  args: (req: ScanRequest) => string[],
  parse: (row: string) => SearchHit | null,
): Scanner {
  return {
    cmd,
    scan: async (cwd, req) => {
      await runRows(cmd, args(req), cwd, {
        signal: req.signal,
        onRow: (row) => {
          const hit = parse(row);
          return hit ? req.onHit(hit) : undefined;
        },
      });
    },
  };
}

/** git grep prints the tree in path order, and stops at a submodule by itself */
export const gitScanner: Scanner = rowScanner(
  GIT,
  // -z: paths verbatim, where the default quotes a non-ASCII name as octal escapes that name no file
  (req) => [
    "grep",
    "-n",
    "-z",
    "-I",
    "-i",
    "-F",
    "--untracked",
    "--no-color",
    `--max-count=${req.perFile}`,
    "-e",
    req.query,
    "--",
  ],
  parseGrepRow,
);

/** the submodules a checkout declares, as paths from its root. Read from `.gitmodules` and not
 * from the index: this runs before every scan, and the index of a large repo is the slow read. */
export async function submodulePaths(cwd: string): Promise<string[]> {
  if (!(await Bun.file(join(cwd, ".gitmodules")).exists())) return [];
  const listed = await git(cwd, "config", "-z", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.path$");
  // -z: the key, a newline, the value, NUL
  return nulSplit(listed.out).flatMap((entry) => {
    const at = entry.indexOf("\n");
    return at < 0 ? [] : [entry.slice(at + 1)];
  });
}

async function pick(): Promise<Scanner> {
  try {
    // the package throws on import where it has no binary for this platform
    const { rgPath } = await import("@vscode/ripgrep");
    // a binary that is there and will not start (another libc, a noexec mount) is found out
    // here once, rather than as a search that finds nothing
    const ran = await run(rgPath, ["--version"], dirname(rgPath));
    if (ran.ok) return rgScanner(rgPath);
    log.warn("search", "ripgrep did not start; searching with git grep", ran.err);
  } catch (e) {
    log.warn("search", "ripgrep is not installed for this platform; searching with git grep", e);
  }
  return gitScanner;
}

let picked: Promise<Scanner> | undefined;

/** the scanner for this machine, settled on the first search and kept */
export function contentScanner(): Promise<Scanner> {
  picked ??= pick();
  return picked;
}
