import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SearchHit } from "@toyon/shared";
import { rgPath } from "@vscode/ripgrep";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { GIT } from "../git/exec.ts";
import { parseRgRow, pathOrder, planChunks, rgScanner, scanStretches } from "./ripgrep.ts";
import type { Scanner } from "./scan.ts";

let cleanup = () => {};
afterEach(() => cleanup());

function repo() {
  const t = tmpRepo();
  cleanup = t.cleanup;
  const write = (rel: string, text = "needle\n") => {
    mkdirSync(join(t.repo, rel, ".."), { recursive: true });
    writeFileSync(join(t.repo, rel), text);
  };
  return { ...t, write };
}

/** every hit a scanner reports, as `path:line`, in the order it reports them */
async function hitsOf(scanner: Scanner, cwd: string, over: { submodules?: string[]; stopAt?: number } = {}) {
  const hits: string[] = [];
  await scanner.scan(cwd, {
    query: "needle",
    perFile: 21,
    enough: 316,
    submodules: over.submodules ?? [],
    signal: new AbortController().signal,
    onHit: (hit: SearchHit) => {
      hits.push(`${hit.path}:${hit.line}`);
      return hits.length === over.stopAt ? false : undefined;
    },
  });
  return hits;
}

// names that are the start of one another, where bytewise order and name by name order part ways
const TRICKY = [
  ".env",
  ".hid/h.txt",
  "A.txt",
  "B/b.txt",
  "a/z.txt",
  "a b.txt",
  "a-b/x.txt",
  "a.d/y.txt",
  "a.ts",
  "a0.txt",
  "b.txt",
  "é/e.txt",
  "豈.txt",
  "😀.txt",
];

describe("parseRgRow", () => {
  test("reads path, line and text off a --null row, the path without the directory it was asked for", () => {
    expect(parseRgRow("./src/a:1:b.ts\x0012:  const x = a ? b : c;  ")).toEqual({
      path: "src/a:1:b.ts",
      line: 12,
      text: "  const x = a ? b : c;  ",
    });
    expect(parseRgRow("no separators")).toBeNull();
    expect(parseRgRow("./a.ts\0notanumber:text")).toBeNull();
    expect(parseRgRow("./a.ts\x0012")).toBeNull();
  });
});

describe("pathOrder", () => {
  test("is the order a sorted ripgrep walk reports files in", () => {
    const r = repo();
    for (const path of TRICKY) r.write(path);
    const walked = sh(r.repo, rgPath, "--files", "--sort=path", "--hidden", "--glob=!.git", "./")
      .split("\n")
      .map((p) => p.slice(2))
      .filter((p) => p !== "README.md");
    expect(walked).toEqual(TRICKY);
    expect([...TRICKY].reverse().sort(pathOrder)).toEqual(TRICKY);
  });
});

describe("planChunks", () => {
  test("names a small folder whole, opens a large one, and keeps path order", () => {
    const list = ["a/1", "a/2", "b/1", "b/2", "b/3", "b/sub/1", "b/sub/2", "c", "d/1"];
    expect(planChunks(list, 2)).toEqual([
      { args: ["./a/"], last: "a/2" },
      // b holds five files, so its own files are named and its folder is taken whole
      { args: ["./b/1", "./b/2"], last: "b/2" },
      { args: ["./b/3", "./b/sub/"], last: "b/sub/2" },
      { args: ["./c", "./d/"], last: "d/1" },
    ]);
  });

  test("a tree no larger than one stretch is the tree itself, and no files is no stretch", () => {
    expect(planChunks(["a/1", "b"], 2)).toEqual([{ args: ["./"], last: "b" }]);
    expect(planChunks([], 2)).toEqual([]);
  });
});

describe("rgScanner", () => {
  /** a tree three folders deep with rules at the root and below it, and the names above at its top */
  function tree() {
    const r = repo();
    for (const path of TRICKY) r.write(path);
    for (const dir of ["pkg/one", "pkg/one/src", "pkg/two", "pkg/two/src/deep", "tools"]) {
      for (let i = 0; i < 7; i++) r.write(`${dir}/f${i}.ts`, "x\nneedle\nneedle\n");
    }
    // a root rule that reaches a deep folder, and a rule that lives in a folder of its own
    r.write(".gitignore", "out/\n");
    r.write("pkg/two/src/out/built.js");
    r.write("pkg/one/.gitignore", "*.log\n");
    r.write("pkg/one/src/run.log");
    r.write("pkg/one/blob.bin", "needle\0\n");
    return r;
  }

  test("stretches of any size, however many at once, report the hits one sorted walk does, in its order", async () => {
    const r = tree();
    // more files than the tree holds: the first walk reads all of it and nothing takes over
    const whole = await hitsOf(rgScanner(rgPath, { chunkFiles: 10_000 }), r.repo);
    expect(whole.length).toBeGreaterThan(80);
    expect(whole.some((h) => h.startsWith("pkg/two/src/out/") || h.endsWith(".log:1") || h.includes("blob"))).toBe(
      false,
    );
    expect(
      [...whole].sort((a, b) => pathOrder(a.slice(0, a.lastIndexOf(":")), b.slice(0, b.lastIndexOf(":")))),
    ).toEqual(whole);
    for (const tune of [
      { chunkFiles: 1, atOnce: 1 },
      { chunkFiles: 3, atOnce: 8 },
      { chunkFiles: 10, atOnce: 2 },
    ]) {
      expect(await hitsOf(rgScanner(rgPath, tune), r.repo)).toEqual(whole);
    }
  });

  test("the stretches alone report the whole tree, or what follows a file already reported", async () => {
    const r = tree();
    const whole = await hitsOf(rgScanner(rgPath, { chunkFiles: 10_000 }), r.repo);
    const files = sh(r.repo, rgPath, "--files", "--sort=path", "--hidden", "--glob=!.git", "./")
      .split("\n")
      .map((p) => p.slice(2));
    const pathOf = (hit: string) => hit.slice(0, hit.lastIndexOf(":"));
    for (const from of [
      null,
      pathOf(whole[0] ?? ""),
      "pkg/one/f3.ts",
      "pkg/two/src/deep/f6.ts",
      pathOf(whole.at(-1) ?? ""),
    ]) {
      const stretches: Scanner = {
        cmd: rgPath,
        scan: (cwd, req) => scanStretches(rgPath, cwd, req, planChunks(files, 3), from, 4),
      };
      const rest = from === null ? whole : whole.filter((h) => pathOrder(pathOf(h), from) > 0);
      expect(await hitsOf(stretches, r.repo)).toEqual(rest);
    }
    // the files at the two ends and in the middle each left something, or nothing, to report
    expect(whole.filter((h) => pathOrder(pathOf(h), "pkg/one/f3.ts") > 0).length).toBeLessThan(whole.length);
  });

  test("a reader that has enough ends the scan with the hits up to there", async () => {
    const r = tree();
    const whole = await hitsOf(rgScanner(rgPath, { chunkFiles: 10_000 }), r.repo);
    expect(await hitsOf(rgScanner(rgPath, { chunkFiles: 3, atOnce: 8 }), r.repo, { stopAt: 40 })).toEqual(
      whole.slice(0, 40),
    );
  });

  test("a submodule is left out of the listing and of every stretch", async () => {
    const r = tree();
    const whole = await hitsOf(rgScanner(rgPath, { chunkFiles: 10_000 }), r.repo);
    const without = whole.filter((h) => !h.startsWith("pkg/two/"));
    for (const chunkFiles of [3, 10_000]) {
      expect(await hitsOf(rgScanner(rgPath, { chunkFiles }), r.repo, { submodules: ["pkg/two"] })).toEqual(without);
    }
  });

  test("in a linked worktree, no rule is taken from a folder above it", async () => {
    const r = tree();
    const outer = join(r.repo, "..", "outer");
    mkdirSync(outer);
    // a rule that would hide every hit, in the folder the worktree sits in
    writeFileSync(join(outer, ".gitignore"), "*\n");
    const linked = join(outer, "wt");
    sh(r.repo, GIT, "add", "-A");
    sh(r.repo, GIT, "commit", "-qm", "tree");
    sh(r.repo, GIT, "worktree", "add", "-q", linked, "-b", "linked");
    const whole = await hitsOf(rgScanner(rgPath, { chunkFiles: 10_000 }), linked);
    expect(whole.length).toBeGreaterThan(80);
    expect(await hitsOf(rgScanner(rgPath, { chunkFiles: 3 }), linked)).toEqual(whole);
  });
});
