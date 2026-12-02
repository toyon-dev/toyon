// A content search with ripgrep that reports its hits in path order while reading the tree on
// every core. ripgrep's own parallel walk prints files as they finish, in no order, and its sorted
// walk is one thread. So the tree is cut into stretches in path order, each read by a sorted walk
// of its own with several running at once, and a stretch's hits are let through only once every
// stretch before it has ended. The rows a person sees then fill from the top down and never move.

import { availableParallelism } from "node:os";
import type { SearchHit } from "@toyon/shared";
import { runRows } from "../git/exec.ts";
import type { Scanner, ScanRequest } from "./scan.ts";

/** the files git grep reads: dotfiles are searched and git's own directory is not, and the ignore
 * rules are git's alone. A config file of the person's own would add flags to every run. */
const WALK = ["--no-config", "--no-messages", "--hidden", "--glob=!.git", "--no-ignore-dot"];
/** no ignore file is read from above the checkout. Left off a run that names folders inside it,
 * which needs the rules of the folders above them; ripgrep stops at the repo's root by itself. */
const WHOLE = ["--no-ignore-parent", "./"];
/** files a stretch holds, about: small enough that the first stretches end soon, large enough
 * that a big repo is tens of runs and not thousands */
const CHUNK_FILES = 1000;

/** an `rg -n --null` row: the path as given (under `./`), NUL, line number, a colon, the line */
export function parseRgRow(row: string): SearchHit | null {
  const a = row.indexOf("\0");
  if (a < 0) return null;
  const b = row.indexOf(":", a + 1);
  if (b < 0) return null;
  const line = Number(row.slice(a + 1, b));
  if (!Number.isInteger(line) || line < 1) return null;
  return { path: row.slice(row.startsWith("./") ? 2 : 0, a), line, text: row.slice(b + 1) };
}

/** UTF-16 puts an astral character's surrogates below U+E000-U+FFFF, and the bytes ripgrep
 * compares put it above them */
const rank = (unit: number) => (unit < 0xd800 ? unit : unit >= 0xe000 ? unit - 0x800 : unit + 0x2000);

/** Path order as a sorted ripgrep walk gives it: a folder's entries by name, bytewise, with a
 * folder's whole contents where its name falls. Taking the separator as below every other
 * character is the same comparison made without cutting the paths into names. */
export function pathOrder(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    if (x === 47) return -1;
    if (y === 47) return 1;
    return rank(x) - rank(y);
  }
  return a.length - b.length;
}

/** a stretch of the tree: what one run is asked to read, and the last file among it */
export interface Chunk {
  args: string[];
  last: string;
}

/** Cuts a list of files, already in path order, into stretches of about `target` files. A folder
 * holding no more than that is named whole, so the run walks it and applies the ignore rules and
 * the binary check as it would anyway; a larger one is opened, its folders taken the same way and
 * the files directly in it named one by one. */
export function planChunks(list: string[], target: number): Chunk[] {
  const chunks: Chunk[] = [];
  let args: string[] = [];
  let size = 0;
  let last = "";
  const add = (arg: string, files: number, lastFile: string) => {
    args.push(arg);
    size += files;
    last = lastFile;
    if (size < target) return;
    chunks.push({ args, last });
    args = [];
    size = 0;
  };
  const open = (lo: number, hi: number, prefix: string) => {
    if (hi - lo <= target) return add(`./${prefix}`, hi - lo, list[hi - 1] ?? "");
    for (let i = lo; i < hi; ) {
      const path = list[i] ?? "";
      const slash = path.indexOf("/", prefix.length);
      if (slash < 0) {
        add(`./${path}`, 1, path);
        i++;
        continue;
      }
      const dir = path.slice(0, slash + 1);
      let j = i + 1;
      while (j < hi && list[j]?.startsWith(dir)) j++;
      open(i, j, dir);
      i = j;
    }
  };
  if (list.length > 0) open(0, list.length, "");
  if (args.length > 0) chunks.push({ args, last });
  return chunks;
}

/** every file a search would read, in path order; none when the listing did not finish */
async function listFiles(bin: string, cwd: string, skip: string[], signal: AbortSignal): Promise<string[]> {
  const list: string[] = [];
  const ran = await runRows(bin, ["--files", "--sort=path", ...WALK, ...skip, ...WHOLE], cwd, {
    signal,
    onRow: (row) => {
      list.push(row.startsWith("./") ? row.slice(2) : row);
      return undefined;
    },
  });
  return ran.ok && !ran.stopped ? list : [];
}

/** one scan's switch and arguments, shared by every ripgrep run it starts */
interface Scan {
  /** aborted when the reader has enough, when the caller's signal aborts, and when the scan ends */
  all: AbortController;
  /** hands a hit to the reader; false once the scan is over */
  emit: (hit: SearchHit) => boolean;
  /** the arguments of a run that reports hits, less the paths it reads */
  match: string[];
  /** the rules that keep a run out of the submodules */
  skip: string[];
  close: () => void;
}

function begin(req: ScanRequest): Scan {
  const all = new AbortController();
  const end = () => all.abort();
  if (req.signal.aborted) end();
  else req.signal.addEventListener("abort", end, { once: true });
  // git grep stops at a submodule and ripgrep would walk into it. The slash holds the rule to
  // that one path from the root, and the path's own glob characters are taken as written.
  const skip = req.submodules.map((path) => `--glob=!/${path.replace(/[\\*?[\]{}!]/g, "\\$&")}`);
  return {
    all,
    emit: (hit) => {
      if (all.signal.aborted) return false;
      if (req.onHit(hit) !== false) return true;
      end();
      return false;
    },
    match: [
      ...WALK,
      "--sort=path",
      "-n",
      "--null",
      "--no-heading",
      "--with-filename",
      "--color=never",
      "-i",
      "-F",
      `--max-count=${req.perFile}`,
      ...skip,
      "-e",
      req.query,
    ],
    skip,
    close: () => {
      req.signal.removeEventListener("abort", end);
      end();
    },
  };
}

/** Reads the stretches, `atOnce` of them side by side, and lets their hits through in the order
 * of the stretches. `from` is a file already reported: it and everything before it is left out. */
async function readStretches(
  bin: string,
  cwd: string,
  scan: Scan,
  chunks: Chunk[],
  from: string | null,
  atOnce: number,
  enough: number,
) {
  const todo = from === null ? chunks : chunks.filter((chunk) => pathOrder(chunk.last, from) > 0);
  const held: SearchHit[][] = todo.map(() => []);
  const ended: boolean[] = todo.map(() => false);
  // the stretch whose hits go straight through; each later one holds its own until it is this
  let head = 0;
  let next = 0;
  const advance = () => {
    while (ended[head]) {
      head++;
      const rows = held[head];
      if (!rows) return;
      held[head] = [];
      for (const hit of rows) if (!scan.emit(hit)) return;
    }
  };
  const worker = async () => {
    while (!scan.all.signal.aborted) {
      const k = next++;
      const chunk = todo[k];
      if (!chunk) return;
      await runRows(bin, [...scan.match, ...chunk.args], cwd, {
        signal: scan.all.signal,
        onRow: (row) => {
          const hit = parseRgRow(row);
          if (!hit || (from !== null && pathOrder(hit.path, from) <= 0)) return undefined;
          if (k === head) return scan.emit(hit) ? undefined : false;
          const rows = held[k] ?? [];
          rows.push(hit);
          // more than the reader can take: once this stretch is let through, the scan is over
          return rows.length < enough ? undefined : false;
        },
      });
      ended[k] = true;
      advance();
    }
  };
  await Promise.all(Array.from({ length: Math.min(atOnce, todo.length) }, worker));
}

/** the stretches alone, with no walk ahead of them: what a scan comes to once they take over */
export async function scanStretches(
  bin: string,
  cwd: string,
  req: ScanRequest,
  chunks: Chunk[],
  from: string | null,
  atOnce: number,
): Promise<void> {
  const scan = begin(req);
  try {
    await readStretches(bin, cwd, scan, chunks, from, atOnce, req.enough);
  } finally {
    scan.close();
  }
}

async function orderedScan(bin: string, cwd: string, req: ScanRequest, chunkFiles: number, atOnce: number) {
  const scan = begin(req);
  try {
    // A sorted walk from the top of the tree, started at once: its hits are in their final order
    // already, so a common word fills the page from it before the files are even listed, and a
    // small repo is read by it whole. A file's rows are kept until the next file's first row
    // shows the file is complete, since the walk may be stopped mid-file below.
    const early = new AbortController();
    if (scan.all.signal.aborted) early.abort();
    else scan.all.signal.addEventListener("abort", () => early.abort(), { once: true });
    let file: SearchHit[] = [];
    // the last file let through whole
    let after = null as string | null;
    const letThrough = (): boolean => {
      const rows = file;
      file = [];
      for (const hit of rows) if (!scan.emit(hit)) return false;
      if (rows[0]) after = rows[0].path;
      return true;
    };
    const walk = runRows(bin, [...scan.match, ...WHOLE], cwd, {
      signal: early.signal,
      onRow: (row) => {
        const hit = parseRgRow(row);
        if (!hit) return undefined;
        if (file[0] && file[0].path !== hit.path && !letThrough()) return false;
        file.push(hit);
        return undefined;
      },
    });
    const listing = listFiles(bin, cwd, scan.skip, scan.all.signal);
    const lead = await Promise.race([walk.then(() => "walk" as const), listing.then(() => "list" as const)]);
    const chunks = lead === "list" ? planChunks(await listing, chunkFiles) : [];
    // one stretch is the walk already running; so is no listing at all
    if (chunks.length > 1) early.abort();
    const walked = await walk;
    if (!walked.stopped) {
      letThrough();
      return;
    }
    // the stretches take over after the last file the walk reported whole
    if (!scan.all.signal.aborted) await readStretches(bin, cwd, scan, chunks, after, atOnce, req.enough);
  } finally {
    scan.close();
  }
}

/** `tune` is for a test, which cuts a small tree into many stretches */
export function rgScanner(bin: string, tune: { chunkFiles?: number; atOnce?: number } = {}): Scanner {
  const chunkFiles = tune.chunkFiles ?? CHUNK_FILES;
  // each run is one thread
  const atOnce = tune.atOnce ?? Math.max(2, Math.min(12, availableParallelism()));
  return { cmd: bin, scan: (cwd, req) => orderedScan(bin, cwd, req, chunkFiles, atOnce) };
}
