// What each test file took on this machine, kept from one run to the next in the shape Bun's
// `--timings` flag reads and `--update-timings` writes. With it `--shard` deals the files by time;
// without it by count, and the suite's time sits in some thirty daemon files, so one shard runs
// for four times as long as another and the whole wait is that one.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** per-file durations in ms, each file by its path from the repo root */
export interface Timings {
  version: number;
  files: Record<string, number>;
}

/** The file's times, or null for one that is missing or is not in that shape. Bun stops a run on a
 * timings file it cannot parse, so a file goes to it only after it was read here. */
export function readTimings(path: string): Timings | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // missing, or cut short when a shard was killed mid-write: the same as no times yet
    return null;
  }
  if (typeof raw !== "object" || raw === null) return null;
  const { version, files } = raw as Partial<Timings>;
  if (typeof version !== "number" || typeof files !== "object" || files === null) return null;
  if (!Object.values(files).every((ms) => typeof ms === "number" && Number.isFinite(ms))) return null;
  return { version, files };
}

/** Written beside the file and renamed over it, so a run that reads it while another saves gets
 * the old times or the new, never half of either. */
export function writeTimings(path: string, timings: Timings): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(timings, null, 2)}\n`);
  renameSync(tmp, path);
}

/** The kept times with a run's laid over them: a file the run did not reach (a filtered run, a
 * shard that died) keeps the time it had, and so does one that is not in this tree, which costs
 * nothing since Bun deals only the files it finds. Null when no shard wrote anything, which leaves
 * the kept file as it is. Times in another version's shape may not mean the same thing, and are
 * dropped for the shape this Bun writes. */
export function foldTimings(kept: Timings | null, ran: Array<Timings | null>): Timings | null {
  const fresh = ran.filter((run) => run !== null);
  const version = fresh[0]?.version;
  if (version === undefined) return null;
  const files = kept?.version === version ? { ...kept.files } : {};
  for (const run of fresh) if (run.version === version) Object.assign(files, run.files);
  return { version, files };
}
