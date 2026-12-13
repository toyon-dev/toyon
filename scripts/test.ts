#!/usr/bin/env bun
// The whole suite as several `bun test` processes side by side, each a shard run serially:
// `bun scripts/test.ts [bun test args]`. Not `bun test --parallel`: on Bun 1.4.2 a parallel
// worker now and then spun for ever inside a synchronous spawn whose child had already exited
// (the git fixtures make thousands of them), and no test timeout can fire on a thread that never
// yields. Three parallel runs of the git fixtures on 1.4.4 did not reproduce it; the parallelism
// stays across processes until a full suite has run the other way, and this wrapper is also what
// holds the machine slot.

import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { holdMachineSlot, MACHINE_DIR } from "./slot.ts";
import { foldTimings, readTimings, writeTimings } from "./timings.ts";

// One shard for every two cores, eight at most. The git fixtures are all spawns, and more test
// processes than the machine can serve make every fixed wait in the suite miss: a three-core CI
// runner gets one shard, which is the serial run. TOYON_TEST_SHARDS names a count outright.
const SHARDS =
  Number(process.env.TOYON_TEST_SHARDS) || Math.max(1, Math.min(8, Math.floor(availableParallelism() / 2)));
const root = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);
// bunfig's [test] timeout does not reach Bun through 1.4.4, which then stops a test at five
// seconds; the git fixtures need the room it asks for whenever the machine is busy with a second run
if (!args.some((arg) => arg.startsWith("--timeout"))) args.unshift("--timeout", "20000");

// queued behind the machine's other runs; inside `check` the slot is already held
await holdMachineSlot("test");

// Bun deals the files to the shards by what each took on the last run, kept in one file for the
// machine: every worktree's test paths are the same, so each learns from the others' runs. The
// shards all read one copy, taken before any starts. Shards that read different times deal
// differently, and a file can then fall to none of them; the kept file can change under a run,
// since a second run on the machine saves when it ends. Each shard writes a file of its own,
// which Bun fills with the files that shard ran.
const TIMINGS = join(MACHINE_DIR, "timings.json");
const scratch = mkdtempSync(join(tmpdir(), "toyon-test-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const known = readTimings(TIMINGS);
const copy = join(scratch, "known.json");
if (known) writeTimings(copy, known);
const ranFile = (i: number) => join(scratch, `shard-${i}.json`);

const runs = Array.from({ length: SHARDS }, async (_, i) => {
  // the update goes to the first file named, the shard's own
  const timings = [`--timings=${ranFile(i)}`, ...(known ? [`--timings=${copy}`] : []), "--update-timings"];
  const proc = Bun.spawn([process.execPath, "test", `--shard=${i + 1}/${SHARDS}`, ...timings, ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  // a shard's output whole, when it ends, so two shards never interleave
  await drain(process.stdout, out);
  await drain(process.stderr, err);
  return code;
});

const failed = (await Promise.all(runs)).filter((code) => code !== 0).length;
// laid over the kept file as it is now, not as it was read: a run that ended meanwhile keeps its times
const next = foldTimings(
  readTimings(TIMINGS),
  runs.map((_, i) => readTimings(ranFile(i))),
);
if (next) writeTimings(TIMINGS, next);
if (failed) console.error(`${failed} of ${SHARDS} test shards failed`);
// an exit code, not process.exit: a write to a pipe is still draining when a shard's output is
// large, and exit would cut it off right where a failure is printed
process.exitCode = failed ? 1 : 0;

function drain(stream: NodeJS.WriteStream, text: string): Promise<void> {
  return new Promise((done) => {
    if (text.length === 0) return done();
    stream.write(text, () => done());
  });
}
