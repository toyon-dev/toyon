import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type WatchFailure, watchPath } from "./watch.ts";

// The daemon's watches run on a thread of their own, so the main thread never waits on the
// platform's watcher. What a caller sees is still a watch: names in, nothing after a close, and a
// path that cannot be watched said through the error callback rather than thrown.

let dir: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "toyon-watch-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** a report that is owed is waited for, not slept past; `step` runs each round, since a watch
 * starts a moment after `watchPath` returns and a write ahead of that is not reported */
async function until(done: () => boolean, step: () => void = () => {}, ms = 5000): Promise<void> {
  const stop = Date.now() + ms;
  while (!done() && Date.now() < stop) {
    step();
    await Bun.sleep(40);
  }
}

test("a write in a watched directory is reported by name, and nothing is after a close", async () => {
  const names: (string | null)[] = [];
  let n = 0;
  const w = watchPath(dir, (name) => names.push(name));
  await until(
    () => names.includes("a.txt"),
    () => writeFileSync(join(dir, "a.txt"), `${n++}\n`),
  );
  expect(names).toContain("a.txt");
  w.close();
  // what the thread had batched before it heard the close is dropped on this side
  const heard = names.length;
  writeFileSync(join(dir, "b.txt"), "b\n");
  await Bun.sleep(400);
  expect(names.length).toBe(heard);
  // closing twice is nothing
  w.close();
}, 15000);

test("a recursive watch names an entry by its path under the watched directory", async () => {
  mkdirSync(join(dir, "deep", "er"), { recursive: true });
  const names: (string | null)[] = [];
  let n = 0;
  const w = watchPath(dir, (name) => names.push(name), { recursive: true });
  const nested = join("deep", "er", "c.txt");
  await until(
    () => names.includes(nested),
    () => writeFileSync(join(dir, nested), `${n++}\n`),
  );
  w.close();
  expect(names).toContain(nested);
}, 15000);

test("a path that is not there is said through onError, as a watch that never started", async () => {
  const failures: WatchFailure[] = [];
  const w = watchPath(join(dir, "nowhere"), () => {}, { onError: (e) => failures.push(e) });
  await until(() => failures.length > 0);
  expect(failures.length).toBe(1);
  expect(failures[0]?.starting).toBe(true);
  // nothing is held for it, so the close has nothing to do and says nothing
  w.close();
}, 15000);

test("a burst of writes to one file arrives as few reports, each name once per batch", async () => {
  const names: (string | null)[] = [];
  const w = watchPath(dir, (name) => names.push(name));
  // armed once a probe write comes back
  let n = 0;
  await until(
    () => names.includes("probe.txt"),
    () => writeFileSync(join(dir, "probe.txt"), `${n++}\n`),
  );
  await Bun.sleep(300);
  names.length = 0;
  for (let i = 0; i < 200; i++) writeFileSync(join(dir, "burst.txt"), `${i}\n`);
  await until(() => names.includes("burst.txt"));
  await Bun.sleep(300);
  w.close();
  const bursts = names.filter((name) => name === "burst.txt").length;
  expect(bursts).toBeGreaterThan(0);
  expect(bursts).toBeLessThan(50);
}, 15000);
