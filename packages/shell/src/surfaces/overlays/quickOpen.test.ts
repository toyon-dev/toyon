import { describe, expect, test } from "bun:test";
import { matchPositions, rankFiles, splitPath, treeOrder, withStatus } from "./quickOpen.ts";

const paths = [
  "src/pages/About.tsx",
  "src/pages/Home.tsx",
  ".gitignore",
  "index.html",
  "src/App.tsx",
  "src/main.tsx",
  "src/style.css",
  "vite.config.ts",
];
const status = [
  { path: "src/App.tsx", xy: " M", add: 38, del: 29 },
  { path: "src/style.css", xy: " M", add: 6 },
  { path: "src/pages/", xy: "??" },
];

describe("withStatus", () => {
  test("files under an untracked directory count as added without counts", () => {
    const row = withStatus(paths, status).find((r) => r.path === "src/pages/Home.tsx")!;
    expect(row.status).toEqual({ path: "src/pages/Home.tsx", xy: "??" });
  });
  test("deleted files come from status even though ls-files no longer lists them", () => {
    const rows = withStatus(["a.ts"], [{ path: "gone.ts", xy: " D", del: 12 }]);
    expect(rows.map((r) => r.path)).toEqual(["a.ts", "gone.ts"]);
  });
});

describe("rankFiles", () => {
  test("empty query: changed files first in panel order, then the rest in tree order", () => {
    const { rows, changed } = rankFiles(paths, status, "");
    expect(rows.map((r) => r.path)).toEqual([
      "src/App.tsx",
      "src/style.css",
      "src/pages/About.tsx",
      "src/pages/Home.tsx",
      ".gitignore",
      "index.html",
      "vite.config.ts",
      "src/main.tsx",
    ]);
    expect(changed).toBe(4);
  });
  test("tree order: a folder's files before its subfolders at every level, byte order within", () => {
    const unsorted = [
      "packages/shell/src/app.ts",
      "packages/shell/package.json",
      "biome.jsonc",
      ".github/workflows/check.yml",
      "packages/bridge/package.json",
      "README.md",
      ".gitignore",
      "docs/images/toyon.gif",
      "docs/agents.md",
      "package.json",
    ];
    expect([...unsorted].sort(treeOrder)).toEqual([
      ".gitignore",
      "README.md",
      "biome.jsonc",
      "package.json",
      ".github/workflows/check.yml",
      "docs/agents.md",
      "docs/images/toyon.gif",
      "packages/bridge/package.json",
      "packages/shell/package.json",
      "packages/shell/src/app.ts",
    ]);
  });
  test("tree order reads a path in place and agrees with reading it segment by segment", () => {
    const bySegments = (a: string, b: string): number => {
      const as = a.split("/"),
        bs = b.split("/");
      for (let i = 0; ; i++) {
        const x = as[i],
          y = bs[i];
        if (x === undefined || y === undefined) return as.length - bs.length;
        const xFile = i === as.length - 1,
          yFile = i === bs.length - 1;
        if (xFile !== yFile) return xFile ? -1 : 1;
        if (x !== y) return x < y ? -1 : 1;
      }
    };
    // names that are prefixes of one another, a file and a folder of one name, and a separator
    // that sorts between the characters a name may hold
    const tricky = [
      "src",
      "srcs",
      "src/a.ts",
      "srcs/a.ts",
      "src/a",
      "src/a/b.ts",
      "src/a.b/c.ts",
      "src/a-b/c.ts",
      "src/a/b/c.ts",
      "src/ab/c.ts",
      "Src/a.ts",
      ".src/a.ts",
      "a",
      "a/a",
      "a/a/a",
      "",
    ];
    for (const a of tricky) for (const b of tricky) expect([a, b, treeOrder(a, b)]).toEqual([a, b, bySegments(a, b)]);
  });
  test("the cap keeps the rows a whole sort would put first, whatever order the list came in", () => {
    const sorted = [
      ".gitignore",
      "README.md",
      "package.json",
      "docs/agents.md",
      "docs/images/toyon.gif",
      "packages/bridge/package.json",
      "packages/shell/package.json",
      "packages/shell/src/app.ts",
    ];
    const shuffled = [5, 2, 7, 0, 4, 1, 6, 3].map((i) => sorted[i]!);
    for (const list of [sorted, [...sorted].reverse(), shuffled]) {
      expect(rankFiles(list, [], "", 3).rows.map((r) => r.path)).toEqual(sorted.slice(0, 3));
      expect(rankFiles(list, [], "", 50).rows.map((r) => r.path)).toEqual(sorted);
    }
    // changed files past the cap: the divider sits at the cap and the first by status order stay
    const many = sorted.map((path) => ({ path, xy: " M" })).reverse();
    const capped = rankFiles(sorted, many, "", 3);
    expect(capped.rows.map((r) => r.path)).toEqual(many.slice(0, 3).map((s) => s.path));
    expect(capped.changed).toBe(3);
  });
  test("query: files of one score come in path order, and the cap cuts after ordering", () => {
    const list = ["c/x.ts", "a/x.ts", "d/x.ts", "b/x.ts"];
    expect(rankFiles(list, [], "x", 2).rows.map((r) => r.path)).toEqual(["a/x.ts", "b/x.ts"]);
    expect(rankFiles(list, [{ path: "d/x.ts", xy: " M" }], "x", 2).rows.map((r) => r.path)).toEqual([
      "d/x.ts",
      "a/x.ts",
    ]);
    expect(rankFiles(list, [], "x", 0).rows).toEqual([]);
  });
  test("query: no divider, basename hits beat directory hits, changed files nudge ahead on ties", () => {
    const { rows, changed } = rankFiles(paths, status, "app");
    expect(changed).toBe(0);
    expect(rows[0]!.path).toBe("src/App.tsx");
  });
  test("query wins over changed status when the changed file barely matches", () => {
    const { rows } = rankFiles(paths, status, "vite");
    expect(rows[0]!.path).toBe("vite.config.ts");
  });
  test("limit caps both the rows and the divider index", () => {
    const { rows, changed } = rankFiles(paths, status, "", 2);
    expect(rows).toHaveLength(2);
    expect(changed).toBe(2);
  });
});

test("splitPath", () => {
  expect(splitPath("src/pages/About.tsx")).toEqual(["About.tsx", "src/pages/"]);
  expect(splitPath("index.html")).toEqual(["index.html", ""]);
});

test("matchPositions walks the same greedy path as the scorer", () => {
  expect(matchPositions("src/App.tsx", "app")).toEqual([4, 5, 6]);
  expect(matchPositions("src/App.tsx", "zz")).toBeNull();
});
