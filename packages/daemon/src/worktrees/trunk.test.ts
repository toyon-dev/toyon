import { expect, spyOn, test } from "bun:test";
import { registered, useWorld, w } from "../../test/helpers/world.ts";
import type { GitResult } from "../git/exec.ts";
import { Trunk } from "./trunk.ts";

useWorld();

test("a fetch failure is said once per outage, and once more when origin answers again", async () => {
  const repoId = await registered();
  const path = w.state.repo(repoId)!.path;
  const trunk = new Trunk({ state: w.state, hub: w.hub, counts: () => undefined, invalidateCounts: () => {} });
  const dns = "fatal: unable to access 'https://github.com/x/y.git/': Could not resolve host: github.com\n";
  const written: string[] = [];
  const stderr = spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
    written.push(String(chunk));
    return true;
  });
  try {
    trunk.noteFetch(repoId, { ok: false, err: dns });
    trunk.noteFetch(repoId, { ok: false, err: dns });
    trunk.noteFetch(repoId, { ok: false, err: dns });
    trunk.noteFetch(repoId, { ok: true, err: "" });
    trunk.noteFetch(repoId, { ok: true, err: "" });
    trunk.noteFetch(repoId, { ok: false, err: "ssh: connect to host github.com port 22: Operation timed out" });
  } finally {
    stderr.mockRestore();
  }
  const lines = written.filter((l) => l.includes("[fetch]")).map((l) => l.replace(/^[0-9:]{8} /, "").trimEnd());
  expect(lines).toEqual([
    `warn  [fetch] could not fetch ${path}: ${dns.trim()}`,
    `info  [fetch] origin answers again for ${path}`,
    `warn  [fetch] could not fetch ${path}: ssh: connect to host github.com port 22: Operation timed out`,
  ]);
  // the trunk still carries the current failure for the rows
  expect(trunk.all()[repoId]?.fetchFailed).toContain("Operation timed out");
});

/** a trunk whose fetches answer from a script, last answer repeating, and whose waits are counted */
function scripted(answers: Array<Partial<GitResult>>) {
  const seen = { fetches: 0, waits: [] as number[] };
  const trunk = new Trunk({
    state: w.state,
    hub: w.hub,
    counts: () => undefined,
    invalidateCounts: () => {},
    fetch: async () => {
      const a = answers[Math.min(seen.fetches++, answers.length - 1)]!;
      return { ok: false, out: "", err: "", exit: a.ok ? 0 : 128, ...a };
    },
    sleep: async (ms) => {
      seen.waits.push(ms);
    },
  });
  return { trunk, seen };
}

const RESET =
  "kex_exchange_identification: read: Connection reset by peer\nfatal: Could not read from remote repository.";

test("a background fetch that fails once is tried again, and a second answer leaves no note", async () => {
  const repoId = await registered();
  const { trunk, seen } = scripted([{ err: RESET }, { ok: true }]);
  await trunk.sync(repoId);
  expect(seen.fetches).toBe(2);
  expect(seen.waits).toEqual([20_000]);
  const status = trunk.all()[repoId]!;
  expect(status.fetchFailed).toBeUndefined();
  expect(status.fetchedAt).toBeGreaterThan(0);
});

test("a background fetch that fails twice running is an outage, said with git's first line", async () => {
  const repoId = await registered();
  const { trunk, seen } = scripted([{ err: RESET }]);
  await trunk.sync(repoId);
  expect(seen.fetches).toBe(2);
  expect(trunk.all()[repoId]?.fetchFailed).toBe("kex_exchange_identification: read: Connection reset by peer");
});

test("while an outage stands a background fetch is not tried twice", async () => {
  const repoId = await registered();
  const { trunk, seen } = scripted([{ err: RESET }]);
  trunk.noteFetch(repoId, { ok: false, err: RESET });
  await trunk.sync(repoId);
  expect(seen.fetches).toBe(1);
  expect(seen.waits).toEqual([]);
});

test("a fetch that hung to the ceiling is not given a second wait", async () => {
  const repoId = await registered();
  const { trunk, seen } = scripted([{ err: "gave up after 10 minutes", exit: "timeout" }]);
  await trunk.sync(repoId);
  expect(seen.fetches).toBe(1);
  expect(seen.waits).toEqual([]);
  expect(trunk.all()[repoId]?.fetchFailed).toBe("gave up after 10 minutes");
});
