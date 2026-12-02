import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { StateStore } from "../core/state.ts";
import { GIT } from "../git/exec.ts";
import type { RuntimeRegistry } from "../runtime/registry.ts";
import type { ReadableWorktree } from "../worktrees/service.ts";
import { rgScanner } from "./ripgrep.ts";
import { contentScanner, gitScanner, parseGrepRow, rowScanner, type Scanner } from "./scan.ts";
import { FileService, SEARCH_MAX, SEARCH_PER_FILE, type SearchPart } from "./service.ts";

let cleanup = () => {};
afterEach(() => cleanup());

function setup(scanner?: () => Promise<Scanner>) {
  const t = tmpRepo();
  cleanup = t.cleanup;
  const wt: ReadableWorktree = {
    id: "w1",
    repoId: "r1",
    path: t.repo,
    name: "repo",
    branch: "main",
    defaultBranch: "main",
    base: "main",
  };
  const files = new FileService(
    new StateStore(t.paths),
    {} as RuntimeRegistry,
    (id) => (id === "w1" ? wt : null),
    scanner,
  );
  const write = (rel: string, text: string) => {
    mkdirSync(join(t.repo, rel, ".."), { recursive: true });
    writeFileSync(join(t.repo, rel), text);
  };
  return { ...t, files, write, commit: () => sh(t.repo, GIT, "add", "-A") && sh(t.repo, GIT, "commit", "-qm", "x") };
}

/** a search's whole page, its parts one after another; null when it was stopped before it sent any */
async function pageOf(files: FileService, query: string, asker: object = {}) {
  const parts: SearchPart[] = [];
  await files.search("w1", query, asker, (part) => parts.push(part));
  const last = parts.at(-1);
  if (!last) return null;
  return { hits: parts.flatMap((p) => p.hits), truncated: last.truncated, done: last.done, parts };
}

describe("parseGrepRow", () => {
  test("reads path, line and text off a -z row, and refuses anything else", () => {
    const row = ["a:b.ts", "12", "  const x = 1;  "].join("\0");
    expect(parseGrepRow(row)).toEqual({ path: "a:b.ts", line: 12, text: "  const x = 1;  " });
    expect(parseGrepRow("no separators")).toBeNull();
    expect(parseGrepRow(["path", "notanumber", "text"].join("\0"))).toBeNull();
  });
});

describe("contentScanner", () => {
  test("is ripgrep where the daemon's own install put its binary", async () => {
    const { rgPath } = await import("@vscode/ripgrep");
    expect((await contentScanner()).cmd).toBe(rgPath);
  });
});

const scanners: Array<[string, () => Promise<Scanner>]> = [
  ["ripgrep", async () => rgScanner((await import("@vscode/ripgrep")).rgPath)],
  // two files a stretch, so every test here also crosses from the first walk to the stretches
  ["ripgrep in small stretches", async () => rgScanner((await import("@vscode/ripgrep")).rgPath, { chunkFiles: 2 })],
  ["git grep", async () => gitScanner],
];

describe.each(scanners)("FileService.search with %s", (_name, scanner) => {
  test("finds tracked and untracked files, not ignored ones, with the path verbatim", async () => {
    const s = setup(scanner);
    s.write("src/a:b.ts", "needle one\n");
    s.write("src/ä.ts", "x\nNEEDLE two\n");
    s.commit();
    s.write("untracked.ts", "needle three\n");
    s.write(".gitignore", "out/\n");
    s.write("out/built.js", "needle four\n");
    const page = await pageOf(s.files, "needle");
    expect(page?.truncated).toBe(false);
    expect(page?.done).toBe(true);
    expect(page?.hits).toEqual([
      { path: "src/a:b.ts", line: 1, text: "needle one" },
      { path: "src/ä.ts", line: 2, text: "NEEDLE two" },
      { path: "untracked.ts", line: 1, text: "needle three" },
    ]);
  });

  test("reads dotfiles, and neither git's own directory, a binary file, nor by any rules but git's", async () => {
    const s = setup(scanner);
    s.write(".config/app.toml", "needle\n");
    // a rule file ripgrep would read and git does not
    s.write(".ignore", "kept.ts\n");
    s.write("kept.ts", "needle\n");
    s.write("blob.bin", "needle\0\n");
    s.commit();
    // git's own files: the branch name is in HEAD and in the ref's path
    sh(s.repo, GIT, "checkout", "-qb", "needle");
    const page = await pageOf(s.files, "needle");
    expect(page?.hits.map((h) => h.path)).toEqual([".config/app.toml", "kept.ts"]);
  });

  test("a submodule's files are not searched, and a folder of the same name deeper down is", async () => {
    const s = setup(scanner);
    s.write("a.ts", "needle\n");
    s.write("src/vendor [x]/kept.ts", "needle\n");
    // a repo of its own, entered in the index as a link and declared the way `submodule add` does
    s.write("vendor [x]/in.ts", "needle\n");
    const inner = join(s.repo, "vendor [x]");
    sh(inner, GIT, "init", "-q");
    sh(inner, GIT, "add", "-A");
    sh(inner, GIT, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "x");
    s.write(".gitmodules", '[submodule "v"]\n\tpath = vendor [x]\n\turl = ./v\n');
    s.commit();
    const page = await pageOf(s.files, "needle");
    expect(page?.hits.map((h) => h.path)).toEqual(["a.ts", "src/vendor [x]/kept.ts"]);
  });

  test("a file gets its share of the page and no more, and the page says so", async () => {
    const s = setup(scanner);
    s.write("a.lock", "needle\n".repeat(SEARCH_PER_FILE + 5));
    s.write("b.ts", "needle\n");
    s.commit();
    const page = await pageOf(s.files, "needle");
    expect(page?.truncated).toBe(true);
    expect(page?.hits.filter((h) => h.path === "a.lock")).toHaveLength(SEARCH_PER_FILE);
    expect(page?.hits.at(-1)).toEqual({ path: "b.ts", line: 1, text: "needle" });
  });

  test("a file at exactly its share is not called truncated", async () => {
    const s = setup(scanner);
    s.write("a.ts", "needle\n".repeat(SEARCH_PER_FILE));
    s.commit();
    const page = await pageOf(s.files, "needle");
    expect(page?.truncated).toBe(false);
    expect(page?.hits).toHaveLength(SEARCH_PER_FILE);
    expect(page?.hits.map((h) => h.line)).toEqual(Array.from({ length: SEARCH_PER_FILE }, (_, i) => i + 1));
  });

  test("the page fills at SEARCH_MAX and the scan is stopped there", async () => {
    const s = setup(scanner);
    for (let i = 0; i < SEARCH_MAX / 10 + 2; i++) s.write(`f${String(i).padStart(3, "0")}.ts`, "needle\n".repeat(10));
    s.commit();
    const page = await pageOf(s.files, "needle");
    expect(page?.truncated).toBe(true);
    expect(page?.hits).toHaveLength(SEARCH_MAX);
  });

  test("a line longer than the row cap is cut, and the file after it still shows", async () => {
    const s = setup(scanner);
    s.write("a.min.js", `${"x".repeat(100_000)}needle${"y".repeat(100_000)}\n`);
    s.write("b.ts", "needle\n");
    s.commit();
    const page = await pageOf(s.files, "needle");
    expect(page?.hits.map((h) => h.path)).toEqual(["a.min.js", "b.ts"]);
    expect(page?.hits[0]?.text.length).toBe(200);
  });

  test("the next query from the same socket stops the one running, which sends nothing", async () => {
    const s = setup(scanner);
    s.write("a.ts", "needle\n");
    s.commit();
    const socket = {};
    const first = pageOf(s.files, "needle", socket);
    const second = pageOf(s.files, "needle", socket);
    expect(await first).toBeNull();
    expect((await second)?.hits).toHaveLength(1);
  });

  test("stopSearch ends the search for that socket alone", async () => {
    const s = setup(scanner);
    s.write("a.ts", "needle\n");
    s.commit();
    const mine = {};
    const theirs = {};
    const a = pageOf(s.files, "needle", mine);
    const b = pageOf(s.files, "needle", theirs);
    s.files.stopSearch(mine);
    expect(await a).toBeNull();
    expect((await b)?.hits).toHaveLength(1);
  });

  test("a hit's text is trimmed and cut for the row", async () => {
    const s = setup(scanner);
    s.write("a.ts", `    ${"needle ".repeat(60)}\n`);
    s.commit();
    const page = await pageOf(s.files, "needle");
    expect(page?.hits[0]?.text.startsWith("needle")).toBe(true);
    expect(page?.hits[0]?.text).toHaveLength(200);
  });

  test("a query under two characters answers an empty page without a scan", async () => {
    const s = setup(scanner);
    expect((await pageOf(s.files, " n "))?.parts).toEqual([{ hits: [], first: true, done: true, truncated: false }]);
  });
});

describe("FileService.search in parts", () => {
  /** a scan that prints the rows of each step, then waits long enough for a part to go out */
  const slowScan =
    (...steps: string[][]): (() => Promise<Scanner>) =>
    async () =>
      rowScanner(
        "/bin/sh",
        () => [
          "-c",
          // path, NUL, the line number 1, NUL, the text: a row as git grep -z writes it
          steps.map((rows) => rows.map((r) => `printf '%s\\0001\\000hit\\n' ${r}`).join("; ")).join("; sleep 0.4; "),
        ],
        parseGrepRow,
      );

  test("hits found before the scan ends are sent ahead of it, and later ones add to the page", async () => {
    const s = setup(slowScan(["a.ts", "b.ts"], ["c.ts"]));
    const page = await pageOf(s.files, "needle");
    expect(page?.parts).toEqual([
      {
        hits: [
          { path: "a.ts", line: 1, text: "hit" },
          { path: "b.ts", line: 1, text: "hit" },
        ],
        first: true,
        done: false,
        truncated: false,
      },
      { hits: [{ path: "c.ts", line: 1, text: "hit" }], first: false, done: true, truncated: false },
    ]);
  });

  test("a scan that finds nothing more still says it is done", async () => {
    const s = setup(slowScan(["a.ts"], []));
    const page = await pageOf(s.files, "needle");
    expect(page?.parts.map((p) => [p.hits.length, p.first, p.done])).toEqual([
      [1, true, false],
      [0, false, true],
    ]);
  });

  test("a search stopped between parts sends no more of them", async () => {
    const s = setup(slowScan(["a.ts"], ["b.ts"]));
    const socket = {};
    const parts: SearchPart[] = [];
    const running = s.files.search("w1", "needle", socket, (part) => {
      parts.push(part);
      s.files.stopSearch(socket);
    });
    await running;
    expect(parts).toHaveLength(1);
    expect(parts[0]?.done).toBe(false);
  });
});

describe("FileService.findElement", () => {
  test("opens the file that writes the element, its path verbatim, over files that only name it", async () => {
    const s = setup();
    s.write("src/ä.tsx", `export const Save = () => (\n  <button className="save">Save recipe</button>\n);\n`);
    s.write("src/app.css", ".save { color: red; }\n");
    s.write("docs/notes.md", "press Save recipe to keep it\n");
    s.commit();
    const r = await s.files.findElement("w1", {
      tag: "button",
      id: "",
      classes: ["save"],
      text: "Save recipe",
      attrs: [],
    });
    expect(r.sure).toBe(true);
    expect(r.hits[0]?.path).toBe("src/ä.tsx");
    expect(r.hits[0]?.line).toBe(2);
  });

  test("a class that matches everywhere does not drown the file that writes the element", async () => {
    const s = setup();
    // the flood sits after the file in path order; git is stopped at the rows the ranking reads,
    // so what comes after the stop is never piped, and what comes before is ranked as before
    s.write("src/a.tsx", `<button className="row">Keep this</button>\n`);
    for (let i = 0; i < 30; i++) s.write(`src/f${i}.tsx`, `<div className="row">\n`.repeat(300));
    s.commit();
    const r = await s.files.findElement("w1", {
      tag: "button",
      id: "",
      classes: ["row"],
      text: "Keep this",
      attrs: [],
    });
    expect(r.sure).toBe(true);
    expect(r.hits[0]?.path).toBe("src/a.tsx");
  });
});
