import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { GIT, lockfileHash, lockfiles, run, runRows, runWatched, spawnEnv } from "./exec.ts";

describe("spawnEnv", () => {
  // landing reads git's stderr for "CONFLICT" and the like, which a translated git never prints
  test("pins messages to English and leaves the other categories as the person set them", () => {
    expect(spawnEnv({ LANG: "de_DE.UTF-8", LANGUAGE: "de:en", PATH: "/bin" }, { GIT_ASKPASS: "" })).toEqual({
      LANG: "de_DE.UTF-8",
      LC_MESSAGES: "C",
      GIT_OPTIONAL_LOCKS: "0",
      PATH: "/bin",
      GIT_ASKPASS: "",
    });
  });

  test("an LC_ALL, which would outrank the pin, is handed down as LANG", () => {
    const env = spawnEnv({ LC_ALL: "de_DE.UTF-8", LANG: "en_US.UTF-8", LC_MESSAGES: "de_DE.UTF-8" });
    expect(env).toEqual({ LANG: "de_DE.UTF-8", LC_MESSAGES: "C", GIT_OPTIONAL_LOCKS: "0" });
  });

  test("a spawn keeps UTF-8 for what git runs, with messages in English", async () => {
    const was = { all: process.env.LC_ALL, lang: process.env.LANG };
    process.env.LC_ALL = "de_DE.UTF-8";
    try {
      const r = await run("sh", ["-c", 'echo "${LC_ALL-unset} $LANG $LC_MESSAGES"'], "/");
      expect(r.out).toBe("unset de_DE.UTF-8 C");
    } finally {
      if (was.all === undefined) delete process.env.LC_ALL;
      else process.env.LC_ALL = was.all;
    }
  });
});

describe("runRows", () => {
  test("hands rows over as they arrive and kills the command when the reader has enough", async () => {
    const rows: string[] = [];
    // a writer that never ends on its own: only the kill ends it
    const r = await runRows("sh", ["-c", "i=0; while :; do i=$((i+1)); echo row$i; done"], "/", {
      onRow: (row) => {
        rows.push(row);
        return rows.length < 3;
      },
    });
    expect(rows).toEqual(["row1", "row2", "row3"]);
    expect(r.stopped).toBe(true);
    expect(r.ok).toBe(true);
  });

  test("a row past rowMax is handed over cut and its tail dropped; the next row is whole", async () => {
    const rows: string[] = [];
    const r = await runRows("sh", ["-c", "printf 'a%.0s' $(seq 1 5000); echo; echo tail"], "/", {
      rowMax: 100,
      onRow: (row) => {
        rows.push(row);
        return true;
      },
    });
    expect(rows.map((x) => x.length)).toEqual([100, 4]);
    expect(rows[1]).toBe("tail");
    expect(r.stopped).toBe(false);
    expect(r.ok).toBe(true);
  });

  test("an abort kills the command, and the result says it was stopped", async () => {
    const ctl = new AbortController();
    const rows: string[] = [];
    // exec, so the kill lands on the sleeper and not on a shell whose child keeps the pipes open
    const p = runRows("sh", ["-c", "echo one; exec sleep 5"], "/", {
      signal: ctl.signal,
      onRow: (row) => {
        rows.push(row);
        ctl.abort();
        return true;
      },
    });
    const r = await p;
    expect(rows).toEqual(["one"]);
    expect(r.stopped).toBe(true);
  });
});

describe("runWatched", () => {
  let t: ReturnType<typeof tmpRepo>;
  /** the repo's own hooks, whatever the machine's global hooksPath says */
  const hook = (name: string, body: string) => {
    const dir = join(t.repo, "hooks");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, name);
    writeFileSync(file, `#!/bin/sh\n${body}\n`);
    chmodSync(file, 0o755);
    sh(t.repo, GIT, "config", "core.hooksPath", dir);
  };
  beforeEach(() => {
    t = tmpRepo();
  });
  afterEach(() => t.cleanup());

  test("says which hook git is in, from git's own trace, and hands out the pid at spawn", async () => {
    hook("pre-commit", "echo checking; git diff --cached --quiet; sleep 0.2");
    writeFileSync(join(t.repo, "a.txt"), "a\n");
    sh(t.repo, GIT, "add", "a.txt");
    const hooks: Array<string | undefined> = [];
    let pid = 0;
    const r = await runWatched(GIT, ["commit", "-q", "-m", "x"], t.repo, {
      onHook: (h) => hooks.push(h),
      onSpawn: (p) => {
        pid = p;
      },
    });
    expect(r.ok).toBe(true);
    expect(pid).toBeGreaterThan(0);
    // the git inside the hook is not this commit's hook, so only the one enter and leave show
    expect(hooks).toEqual(["pre-commit", undefined]);
    expect(r.text).toContain("checking");
  });

  test("a step still running at its ceiling comes back as a timeout that names the ceiling", async () => {
    hook("pre-commit", "sleep 30");
    writeFileSync(join(t.repo, "a.txt"), "a\n");
    sh(t.repo, GIT, "add", "a.txt");
    const started = Date.now();
    const r = await runWatched(GIT, ["commit", "-q", "-m", "x"], t.repo, { timeoutMs: 300 });
    expect(r.ok).toBe(false);
    expect(r.exit).toBe("timeout");
    expect(r.ceilingMs).toBe(300);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(sh(t.repo, GIT, "log", "--format=%s")).toBe("init");
  }, 15_000);
});

describe("run", () => {
  test("gives up at its ceiling and says so, instead of holding its caller for good", async () => {
    const started = Date.now();
    const r = await run("sleep", ["30"], "/", undefined, { timeoutMs: 200 });
    expect(r.ok).toBe(false);
    expect(r.exit).toBe("timeout");
    expect(r.err).toContain("gave up after");
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("a command inside the ceiling comes back as before", async () => {
    const r = await run("echo", ["hi"], "/", undefined, { timeoutMs: 5_000 });
    expect(r).toMatchObject({ ok: true, out: "hi", exit: 0 });
  });

  describe("at the ceiling", () => {
    let t: ReturnType<typeof tmpRepo>;
    /** what the command under test left running, ended with the test */
    let strays: string[];
    beforeEach(() => {
      t = tmpRepo();
      strays = [];
    });
    afterEach(() => {
      for (const file of strays) {
        try {
          process.kill(Number(readFileSync(file, "utf8")), "SIGKILL");
        } catch {
          // never started, or already gone
        }
      }
      t.cleanup();
    });
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };

    test("a git that holds index.lock takes the lock with it", async () => {
      // a fast-forward whose checkout waits on a smudge filter: git holds index.lock for as long
      // as the filter runs, which is a landing's merge stuck past its ceiling
      const lock = join(t.repo, ".git", "index.lock");
      const held = join(t.paths.home, "held");
      const pid = join(t.paths.home, "filter.pid");
      strays.push(pid);
      sh(t.repo, GIT, "checkout", "-q", "-b", "next");
      writeFileSync(join(t.repo, ".gitattributes"), "*.slow filter=slow\n");
      writeFileSync(join(t.repo, "a.slow"), "a\n");
      sh(t.repo, GIT, "add", "-A");
      sh(t.repo, GIT, "commit", "-q", "-m", "slow");
      sh(t.repo, GIT, "checkout", "-q", "main");
      // the filter says whether the lock was there when it ran, so a pass is never an early kill
      sh(
        t.repo,
        GIT,
        "config",
        "filter.slow.smudge",
        `test -f '${lock}' && : > '${held}'; echo $$ > '${pid}'; exec sleep 30`,
      );
      const r = await run(GIT, ["merge", "--ff-only", "next"], t.repo, undefined, { timeoutMs: 1000 });
      expect(r.exit).toBe("timeout");
      expect(existsSync(held)).toBe(true);
      expect(existsSync(lock)).toBe(false);
      // and the next write to the index in that checkout is not refused
      sh(t.repo, GIT, "reset", "-q", "--hard");
    }, 15_000);

    test("a command that ignores SIGTERM is killed after the grace", async () => {
      const file = join(t.paths.home, "deaf.pid");
      strays.push(file);
      const started = Date.now();
      const r = await run("sh", ["-c", `trap "" TERM; echo $$ > '${file}'; exec sleep 30`], "/", undefined, {
        timeoutMs: 300,
        graceMs: 200,
      });
      expect(r.exit).toBe("timeout");
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(alive(Number(readFileSync(file, "utf8")))).toBe(false);
    });
  });
});

describe("lockfiles", () => {
  let t: ReturnType<typeof tmpRepo>;
  beforeEach(() => {
    t = tmpRepo();
  });
  afterEach(() => t.cleanup());

  const write = (rel: string, body: string) => {
    mkdirSync(join(t.repo, rel, ".."), { recursive: true });
    writeFileSync(join(t.repo, rel), body);
  };
  const track = () => {
    sh(t.repo, GIT, "add", "-A");
    sh(t.repo, GIT, "commit", "-qm", "files");
  };

  test("the root's as they stand on the disk, then the ones tracked in folders", async () => {
    write("uv.lock", "root\n");
    write("web/yarn.lock", "web\n");
    write("api/deep/poetry.lock", "api\n");
    // a dependency's own, and a folder's nobody committed: neither pins this tree's install
    write("web/node_modules/dep/yarn.lock", "dep\n");
    writeFileSync(join(t.repo, ".gitignore"), "node_modules/\n");
    track();
    write("scratch/bun.lock", "untracked\n");
    expect(await lockfiles(t.repo)).toEqual(["uv.lock", "api/deep/poetry.lock", "web/yarn.lock"]);
  });

  test("a tree with lockfiles at the root alone hashes their contents in the list's order", async () => {
    write("yarn.lock", "y\n");
    write("bun.lock", "b\n");
    const want = createHash("sha1").update("b\n").update("y\n").digest("hex");
    expect(await lockfileHash(t.repo)).toBe(want);
  });

  test("a folder's lockfile moves the hash when it changes, and when it moves", async () => {
    write("web/yarn.lock", "one\n");
    track();
    const first = await lockfileHash(t.repo);
    expect(first).not.toBe(createHash("sha1").digest("hex"));
    write("web/yarn.lock", "two\n");
    const second = await lockfileHash(t.repo);
    expect(second).not.toBe(first);
    sh(t.repo, GIT, "mv", "web", "site");
    expect(await lockfileHash(t.repo)).not.toBe(second);
  });

  test("a directory that is no repo has its root's alone", async () => {
    const dir = join(t.paths.home, "plain");
    mkdirSync(join(dir, "web"), { recursive: true });
    writeFileSync(join(dir, "bun.lock"), "");
    writeFileSync(join(dir, "web", "yarn.lock"), "");
    expect(await lockfiles(dir)).toEqual(["bun.lock"]);
  });
});
