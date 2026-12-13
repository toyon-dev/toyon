import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldTimings, readTimings, type Timings, writeTimings } from "./timings.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "toyon-timings-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a file that is missing, cut short or in another shape reads as no times", () => {
  expect(readTimings(join(dir, "none.json"))).toBeNull();
  const path = join(dir, "t.json");
  for (const body of [
    '{"version": 1, "files": {"a.test.ts": 12',
    "[]",
    '{"files": {}}',
    '{"version": 1, "files": {"a": "12"}}',
  ]) {
    writeFileSync(path, body);
    expect(readTimings(path)).toBeNull();
  }
});

test("what was written reads back, and the write leaves nothing beside it", () => {
  const path = join(dir, "deep", "t.json");
  const timings = { version: 1, files: { "a.test.ts": 12, "b.test.ts": 0 } };
  writeTimings(path, timings);
  expect(readTimings(path)).toEqual(timings);
  expect(readdirSync(join(dir, "deep"))).toEqual(["t.json"]);
});

test("a run's times replace the kept ones for the files it ran and leave the rest", () => {
  const kept = { version: 1, files: { "a.test.ts": 10, "b.test.ts": 20, "gone.test.ts": 30 } };
  const ran: Array<Timings | null> = [
    { version: 1, files: { "a.test.ts": 11 } },
    null,
    { version: 1, files: { "c.test.ts": 5 } },
  ];
  expect(foldTimings(kept, ran)).toEqual({
    version: 1,
    files: { "a.test.ts": 11, "b.test.ts": 20, "gone.test.ts": 30, "c.test.ts": 5 },
  });
  expect(foldTimings(null, ran)?.files).toEqual({ "a.test.ts": 11, "c.test.ts": 5 });
});

test("a run that wrote nothing leaves the kept times alone", () => {
  expect(foldTimings({ version: 1, files: { "a.test.ts": 10 } }, [null, null])).toBeNull();
});

test("kept times in another version's shape are dropped for the run's", () => {
  const kept = { version: 1, files: { "a.test.ts": 10, "b.test.ts": 20 } };
  expect(foldTimings(kept, [{ version: 2, files: { "a.test.ts": 11 } }])).toEqual({
    version: 2,
    files: { "a.test.ts": 11 },
  });
});
