import { describe, expect, test } from "bun:test";
import type { PathEntry, PathTarget, RepoInfo } from "@toyon/shared";
import {
  destination,
  folderName,
  folderRows,
  isStanding,
  parentFolder,
  rowsFor,
  splitTypedPath,
} from "./projectPicker.ts";

const HOME = "/Users/k";
const repo = (name: string, path: string): RepoInfo => ({
  id: name,
  name,
  path,
  defaultBranch: "main",
  config: { run: {} },
  configFile: ".toyon/settings.json",
  needsSetup: false,
});
const dir = (name: string, path: string, isRepo = false): PathEntry => ({ name, path, isRepo, isFile: false });
const file = (name: string, path: string): PathEntry => ({ name, path, isRepo: false, isFile: true });
const target = (t: Partial<PathTarget>): PathTarget => ({
  exists: false,
  isDir: false,
  isRepo: false,
  isFile: false,
  parentExists: true,
  ...t,
});

const STANDING: string[] = ["disk", "new", "from-url", "add-machine"];
const kinds = (out: ReturnType<typeof all>): string[] => out.map((r) => r.kind);

/** every row for a query: the list, then the standing rows the picker holds under it */
function all(query: string, over: Partial<Parameters<typeof rowsFor>[0]> = {}) {
  return rowsFor({
    query,
    repos: [],
    pending: [],
    entries: [],
    target: target({}),
    answered: query,
    home: HOME,
    ...over,
  });
}

/** the rows of the list itself, which is what a query decides */
const rows = (query: string, over: Partial<Parameters<typeof rowsFor>[0]> = {}) =>
  all(query, over).filter((r) => !isStanding(r));

describe("splitTypedPath", () => {
  test("separates the folder from the leaf", () => {
    expect(splitTypedPath("~/Projects/foo")).toEqual({ parent: "~/Projects", name: "foo" });
    expect(splitTypedPath("~/Projects/foo/")).toEqual({ parent: "~/Projects", name: "foo" });
    expect(splitTypedPath("/foo")).toEqual({ parent: "/", name: "foo" });
    expect(splitTypedPath("foo")).toEqual({ parent: "", name: "foo" });
  });
});

describe("destination", () => {
  test("joins without doubling the separator", () => {
    expect(destination("~/Projects", "foo")).toBe("~/Projects/foo");
    expect(destination("~/Projects/", "foo")).toBe("~/Projects/foo");
    expect(destination("/", "foo")).toBe("/foo");
  });
});

describe("rowsFor: a name", () => {
  test("matches registered projects first, and still offers the name as a new one", () => {
    const repos = [repo("cookbook", "/Users/k/Projects/cookbook")];
    expect(rows("cook", { repos }).map((r) => r.kind)).toEqual(["repo", "create"]);
  });

  test("offers to make one when nothing by that name is open", () => {
    expect(rows("brand-new")).toEqual([{ kind: "create", name: "brand-new", parent: null }]);
  });

  test("a name that only matches a path is not taken", () => {
    // every project in ~/Projects contains "projects"; none of them is called that
    const repos = [repo("toyon", "/Users/k/Projects/toyon"), repo("toyon-site", "/Users/k/Projects/toyon-site")];
    expect(rows("projects", { repos }).at(-1)).toEqual({ kind: "create", name: "projects", parent: null });
    expect(rows("site", { repos }).map((r) => r.kind)).toEqual(["repo", "create"]);
  });

  test("a project already called exactly that is the project, not an offer to make another", () => {
    const repos = [repo("toyon", "/Users/k/Projects/toyon"), repo("toyon-site", "/Users/k/Projects/toyon-site")];
    expect(rows("Toyon", { repos }).some((r) => r.kind === "create")).toBe(false);
  });

  test("offers nothing for a name no folder could have", () => {
    expect(rows("my project")).toEqual([]);
    expect(rows(".hidden")).toEqual([]);
  });

  test("a relative path is not a name, and the daemon reports nowhere for it", () => {
    // browsePath only answers absolute paths, so `../x` comes back with parentExists false and
    // there is nothing to offer: it is neither a project name nor a place one could go
    expect(rows("../escape", { target: target({ parentExists: false }) })).toEqual([]);
  });

  test("an empty query lists the projects, then the ways to start one and to open one", () => {
    expect(all("")).toEqual([{ kind: "disk" }, { kind: "new" }, { kind: "from-url" }, { kind: "add-machine" }]);
    const repos = [repo("cookbook", "/Users/k/Projects/cookbook"), repo("bike", "/Users/k/Projects/bike")];
    expect(kinds(all("", { repos }))).toEqual(["repo", "repo", ...STANDING]);
  });

  test("the open project leads the standing list, so down from it is always the next project", () => {
    // in send order the open one can sit second (the other was sent to more recently), which put
    // the cursor on row two and sent ↓ to "new project" instead of the other project
    const repos = [repo("server", "/Users/k/Projects/server"), repo("pulse", "/Users/k/Projects/pulse")];
    const names = (current: string | null) =>
      rows("", { repos, current }).flatMap((r) => (r.kind === "repo" ? [r.repo.id] : []));
    expect(names("pulse")).toEqual(["pulse", "server"]);
    expect(names("server")).toEqual(["server", "pulse"]);
    expect(names(null)).toEqual(["server", "pulse"]);
    // a typed name ranks by the match, since typing puts the cursor on the first row anyway
    expect(rows("serv", { repos, current: "pulse" }).map((r) => r.kind)).toEqual(["repo", "create"]);
  });

  test("every project is listed, however many there are, with the standing rows after them all", () => {
    const repos = Array.from({ length: 40 }, (_, i) => repo(`p${i}`, `/Users/k/Projects/p${i}`));
    const out = all("", { repos });
    expect(out.filter((r) => r.kind === "repo").length).toBe(40);
    expect(kinds(out.slice(40))).toEqual(STANDING);
  });

  test("the standing rows follow a typed name too, after its own create row", () => {
    // in the list and first, so enter on a name that matches nothing makes it
    expect(kinds(all("brand-new"))).toEqual(["create", ...STANDING]);
    // a name that cannot be a project's has no create row, and the standing rows still stand
    expect(kinds(all("my project"))).toEqual(STANDING);
    expect(kinds(all("https://github.com/x/y.git"))).toEqual(["clone", ...STANDING]);
  });

  test("the standing rows are the end of the list, which is what the picker holds under it", () => {
    const repos = [repo("cookbook", "/Users/k/Projects/cookbook")];
    const work = { origin: "https://work.ts.net", name: "work", repos: [repo("api", "/w/api")] };
    for (const q of ["", "cook", "api", "zzz", "github.com/x/y"]) {
      const out = all(q, { repos, others: [work] });
      const from = out.findIndex(isStanding);
      expect(kinds(out.slice(from))).toEqual(STANDING);
      expect(out.slice(0, from).some(isStanding)).toBe(false);
    }
    // a path is a walk of the disk, and the form that asks for a URL takes nothing else
    expect(all("~/Projects", { target: target({ exists: true, isDir: true }) }).some(isStanding)).toBe(false);
    expect(all("", { urlOnly: true }).some(isStanding)).toBe(false);
  });

  test("a pasted git URL is a clone, not a name", () => {
    expect(rows("https://github.com/x/y.git")).toEqual([
      { kind: "clone", url: "https://github.com/x/y.git", name: "y" },
    ]);
    expect(rows("git@github.com:x/y.git")[0]?.kind).toBe("clone");
    // a page copied from the address bar is the repository it is on, and the branch when it was on one
    expect(rows("github.com/x/y/tree/dev")).toEqual([
      { kind: "clone", url: "https://github.com/x/y", name: "y", branch: "dev" },
    ]);
  });

  test("the standing rows say a clone from a URL is possible, and its form takes nothing else", () => {
    expect(kinds(all(""))).toEqual(STANDING);
    expect(rows("", { urlOnly: true })).toEqual([]);
    expect(rows("my-app", { urlOnly: true })).toEqual([]);
    expect(rows("~/Projects", { urlOnly: true })).toEqual([]);
    expect(rows("https://github.com/x/y", { urlOnly: true })).toEqual([
      { kind: "clone", url: "https://github.com/x/y", name: "y" },
    ]);
  });
});

describe("rowsFor: an import in flight", () => {
  const importing = {
    id: "i1",
    name: "my-app",
    parent: "~/Projects",
    url: "https://github.com/x/my-app",
    startedAt: 0,
    lines: [],
  };

  test("a clone in flight is listed with the projects, after the ones you can open", () => {
    const repos = [repo("cookbook", "/Users/k/Projects/cookbook")];
    const out = rows("", { repos, pending: [importing] });
    expect(out.map((r) => r.kind)).toEqual(["repo", "pending"]);
  });

  test("it is findable by name and by url, since half of one is what you would type", () => {
    expect(rows("my-app", { pending: [importing] }).map((r) => r.kind)).toEqual(["pending"]);
    // "github" is also a name nobody has taken, so the create row follows it
    expect(rows("github", { pending: [importing] }).map((r) => r.kind)).toEqual(["pending", "create"]);
  });

  test("a name that matches an import is not also an offer to create that name", () => {
    // otherwise the same word would offer both "watch this" and "make another one here"
    expect(rows("my-app", { pending: [importing] }).some((r) => r.kind === "create")).toBe(false);
  });
});

describe("rowsFor: a path", () => {
  const entries = [dir("foo", "~/Projects/foo"), dir("forms", "~/Projects/forms")];

  test("a leaf that is not there yet, under a parent that is, can be created", () => {
    const out = rows("~/Projects/brand-new", { target: target({ parentExists: true }) });
    expect(out).toEqual([{ kind: "create", name: "brand-new", parent: "~/Projects" }]);
  });

  test("a typo offers nothing at all: this is the whole containment story", () => {
    expect(rows("~/Projcts/foo", { target: target({ parentExists: false }) })).toEqual([]);
    // and it does not matter how deep the typo is
    expect(rows("~/Projects/a/b", { target: target({ parentExists: false }) })).toEqual([]);
  });

  test("an existing folder is a step on the way first, so enter still descends", () => {
    const out = rows("~/Projects/foo", { entries, target: target({ exists: true, isDir: true }) });
    expect(out.map((r) => r.kind)).toEqual(["dir", "dir", "init"]);
  });

  test("a folder that is no project yet can become one where it is, trailing slash or not", () => {
    const plain = target({ exists: true, isDir: true });
    const init = { kind: "init" as const, path: "~/Projects/bonn" };
    // a folder of files with no subfolder: the one row is the folder itself
    expect(rows("~/Projects/bonn", { target: plain })).toEqual([init]);
    expect(rows("~/Projects/bonn/", { target: plain })).toEqual([init]);
    expect(rows("/opt/bonn", { target: plain })).toEqual([{ kind: "init", path: "/opt/bonn" }]);
  });

  test("a place projects are kept in is not offered as one", () => {
    const plain = target({ exists: true, isDir: true });
    const repos = [repo("foo", "/Users/k/Projects/foo")];
    expect(rows("~/Projects/", { entries, target: plain, repos }).map((r) => r.kind)).toEqual(["dir", "dir"]);
    expect(rows("~/Projects", { entries, target: plain, repos }).map((r) => r.kind)).toEqual(["dir", "dir"]);
    expect(rows("~", { target: plain })).toEqual([]);
    expect(rows("~/", { target: plain })).toEqual([]);
    expect(rows("/", { target: plain })).toEqual([]);
    // a file is neither a step nor a project: its own row, listed as an entry, is all there is
    expect(rows("~/Projects/notes.txt", { target: target({ exists: true, isFile: true }) })).toEqual([]);
  });

  test("a file in the listing is a row that opens it, where the daemon put it", () => {
    const notes = file("notes.txt", "~/Projects/notes.txt");
    // a folder that holds projects, so the listing is all there is
    const repos = [repo("foo", "/Users/k/Projects/foo")];
    const plain = target({ exists: true, isDir: true });
    const out = rows("~/Projects/", { entries: [...entries, notes], target: plain, repos });
    expect(out).toEqual([...entries.map((entry) => ({ kind: "dir" as const, entry })), { kind: "file", entry: notes }]);
    // typed out in full, the file is the one entry its name matches, and nothing is made of it
    expect(rows("~/Projects/notes.txt", { entries: [notes], target: target({ exists: true, isFile: true }) })).toEqual([
      { kind: "file", entry: notes },
    ]);
  });

  test("an existing repo can be opened, trailing slash or not", () => {
    const isRepo = target({ exists: true, isDir: true, isRepo: true });
    expect(rows("~/Projects/foo", { entries, target: isRepo }).at(-1)).toEqual({
      kind: "open",
      path: "~/Projects/foo",
    });
    expect(rows("~/Projects/foo/", { entries, target: isRepo }).at(-1)).toEqual({
      kind: "open",
      path: "~/Projects/foo",
    });
  });

  test("a trailing slash is a folder to look inside, never a leaf to make", () => {
    const out = rows("~/Projects/", { entries, target: target({ exists: true, isDir: true }) });
    expect(out.some((r) => r.kind === "create")).toBe(false);
    expect(rows("~/Projects/brand-new/", { target: target({ parentExists: true }) })).toEqual([]);
  });

  // browse-path is debounced, so `paths` routinely describes the previous query. Without this the
  // create row appears from a stale "nothing here" and is replaced on the next keystroke.
  test("says nothing new while the daemon's answer is for an older query", () => {
    const out = rows("~/Projects/brand-new", { entries, answered: "~/Projects/bran" });
    expect(out.map((r) => r.kind)).toEqual(["dir", "dir"]);
  });
});

describe("parentFolder and folderName", () => {
  test("walk up the way a path would be typed", () => {
    expect(parentFolder("~/Projects", HOME)).toBe("~");
    expect(parentFolder("~", HOME)).toBe("/Users");
    expect(parentFolder("/Users", HOME)).toBe("/");
    expect(parentFolder("/", HOME)).toBeNull();
    // with no home known, `~` is not somewhere that can be walked out of
    expect(parentFolder("~", "")).toBeNull();
  });

  test("name a folder, including home and the top of the disk", () => {
    expect(folderName("~/Projects/", HOME)).toBe("Projects");
    expect(folderName("~", HOME)).toBe("k");
    expect(folderName("/", HOME)).toBe("/");
  });
});

describe("folderRows", () => {
  const folders = (query: string, over: Partial<Parameters<typeof folderRows>[0]> = {}) =>
    folderRows({
      query,
      entries: [],
      target: target({ exists: true, isDir: true }),
      answered: query,
      home: HOME,
      ...over,
    });
  const kinds = (rs: ReturnType<typeof folderRows>) => rs.map((r) => (r.kind === "dir" ? r.entry.name : r.kind));

  test("the folder being shown comes first, then the way up, then what is inside", () => {
    const entries = [dir("work", "~/Projects/work"), dir("toys", "~/Projects/toys")];
    const out = folders("~/Projects/", { entries });
    expect(out[0]).toEqual({ kind: "here", path: "~/Projects" });
    expect(out[1]).toEqual({ kind: "up", path: "~" });
    expect(kinds(out)).toEqual(["here", "up", "work", "toys"]);
  });

  test("a project is not a place to put one, and nor is a file", () => {
    const entries = [
      dir("toyon", "~/Projects/toyon", true),
      dir("work", "~/Projects/work"),
      file("a.md", "~/Projects/a.md"),
    ];
    expect(kinds(folders("~/Projects/", { entries }))).toEqual(["here", "up", "work"]);
    expect(folders("~/Projects/toyon/", { target: target({ exists: true, isDir: true, isRepo: true }) })[0]?.kind).toBe(
      "up",
    );
  });

  test("a typed prefix narrows what is inside, and the folder shown is the one it is typed in", () => {
    const entries = [dir("work", "~/Projects/work"), dir("toys", "~/Projects/toys")];
    const out = folders("~/Projects/wo", { entries, target: target({ parentExists: true }) });
    expect(kinds(out)).toEqual(["here", "up", "work"]);
    expect(out[0]).toEqual({ kind: "here", path: "~/Projects" });
  });

  test("an answer still describing the folder just left lists none of it", () => {
    // clicked into ~/Projects; the daemon has only answered for ~ so far
    const stale = [dir("Desktop", "~/Desktop"), dir("Projects", "~/Projects")];
    const out = folders("~/Projects/", { entries: stale, answered: "~/" });
    expect(kinds(out)).toEqual(["here", "up"]);
  });

  test("a folder the daemon has not looked at yet is offered; one it found missing is not", () => {
    expect(folders("~/Projcts/", { answered: "~/" })[0]?.kind).toBe("here");
    expect(folders("~/Projcts/", { target: target({ exists: false }) })[0]?.kind).toBe("up");
  });

  test("compares paths the daemon collapsed against a path typed out in full", () => {
    const entries = [dir("work", "~/Projects/work")];
    expect(kinds(folders("/Users/k/Projects/", { entries }))).toEqual(["here", "up", "work"]);
  });

  test("the top of the disk has no way up, and a query that is not a path lists nothing", () => {
    expect(kinds(folders("/"))).toEqual(["here"]);
    expect(folders("projects")).toEqual([]);
    expect(folders("../")).toEqual([]);
  });
});

describe("rowsFor: other machines", () => {
  const work = {
    origin: "https://work.tail1234.ts.net",
    name: "work",
    repos: [repo("site", "/w/site"), repo("api", "/w/api")],
  };
  test("their projects follow this machine's in one list, each row naming its machine", () => {
    const out = all("", { repos: [repo("cookbook", "/Users/k/Projects/cookbook")], others: [work] });
    expect(kinds(out)).toEqual(["repo", "repo", "repo", ...STANDING]);
    const far = out.filter((r) => r.kind === "repo" && r.machine);
    expect(far.map((r) => (r.kind === "repo" ? r.repo.name : ""))).toEqual(["site", "api"]);
    expect(far.map((r) => (r.kind === "repo" ? r.machine?.origin : ""))).toEqual([work.origin, work.origin]);
  });
  test("the first row listed of a machine is marked, since it says how the machine stands", () => {
    const first = (q: string) =>
      rows(q, { others: [work] }).flatMap((r) => (r.kind === "repo" && r.first ? [r.repo.name] : []));
    expect(first("")).toEqual(["site"]);
    // narrowed, the first that is left carries it
    expect(first("api")).toEqual(["api"]);
    const here = rows("", { repos: [repo("cookbook", "/Users/k/Projects/cookbook")] });
    expect(here.some((r) => r.kind === "repo" && r.first)).toBe(false);
  });
  test("a name narrows every machine's list, and the machine's own name finds all of its projects", () => {
    const out = rows("api", { repos: [repo("cookbook", "/Users/k/Projects/cookbook")], others: [work] });
    expect(out.map((r) => (r.kind === "repo" ? r.repo.name : r.kind))).toEqual(["create", "api"]);
    const byMachine = rows("work", { repos: [], others: [work] });
    expect(byMachine.filter((r) => r.kind === "repo").length).toBe(2);
  });
  test("a project here with the typed name is still the project, with the far ones after it", () => {
    const out = rows("site", { repos: [repo("site", "/Users/k/Projects/site")], others: [work] });
    expect(
      out.map((r) => (r.kind === "repo" ? `${r.repo.name}${r.machine ? `@${r.machine.name}` : ""}` : r.kind)),
    ).toEqual(["site", "site@work"]);
  });
  test("a machine with no project to list is still listed, as its own row, found by its name", () => {
    const asleep = { origin: "https://box.fly.dev", name: "box", repos: [] };
    const out = rows("", { others: [work, asleep] });
    // after every project: the list is projects first, and a machine is not one
    expect(out.map((r) => (r.kind === "machine" ? `machine:${r.machine.name}` : r.kind))).toEqual([
      "repo",
      "repo",
      "machine:box",
    ]);
    const both = rows("o", { others: [work, asleep] });
    expect(both.map((r) => (r.kind === "machine" ? "machine" : r.kind === "repo" ? r.repo.name : r.kind))).toEqual([
      "create",
      "site",
      "api",
      "machine",
    ]);
    expect(rows("box", { others: [work, asleep] }).map((r) => r.kind)).toEqual(["create", "machine"]);
    expect(rows("api", { others: [work, asleep] }).map((r) => r.kind)).toEqual(["create", "repo"]);
  });
});
