import { describe, expect, test } from "bun:test";
import {
  candidateName,
  collapseHome,
  defaultParent,
  gitUrl,
  projectNameError,
  projectNameFrom,
  repoAddress,
} from "./project.ts";

const HOME = "/Users/k";
const repo = (id: string, path: string) => ({ id, path });

const ok = (name: string) => expect(projectNameError(name)).toBeNull();
const bad = (name: string) => expect(projectNameError(name)).toBeString();

describe("projectNameError", () => {
  test("takes the names people actually use, unicode included", () => {
    ok("toyon");
    ok("my-app");
    ok("app_2");
    ok("site.v2");
    ok("café");
    ok("  spaced-out  "); // trimmed before it is judged
  });

  test("refuses anything that would not be one new folder", () => {
    bad("");
    bad("   ");
    bad("a/b");
    bad("a\\b");
    bad(".");
    bad("..");
  });

  test("refuses names that would confuse git or hide the folder", () => {
    bad("-x"); // reads as a flag
    bad(".hidden");
    bad("my project"); // a space follows the folder into every command that names it
    bad("x".repeat(101));
  });

  test("refuses control characters, which a filesystem would otherwise accept", () => {
    bad(`a${String.fromCharCode(0)}b`);
    bad(`a${String.fromCharCode(27)}b`);
    bad(`a${String.fromCharCode(127)}b`);
  });

  test("takes a joiner a script needs between its letters: the name is the person's own", () => {
    ok(`\u0645\u06cc${String.fromCharCode(0x200c)}\u062e\u0648\u0627\u0647\u0645`); // Persian, zero-width non-joiner
  });
});

describe("collapseHome", () => {
  test("writes a path the way it would be typed back in", () => {
    expect(collapseHome("/Users/k/Projects", HOME)).toBe("~/Projects");
    expect(collapseHome("/Users/k", HOME)).toBe("~");
    expect(collapseHome("/opt/src", HOME)).toBe("/opt/src");
    // a segment boundary, not a prefix: another person's home is not inside this one
    expect(collapseHome("/Users/kate/src", HOME)).toBe("/Users/kate/src");
    expect(collapseHome("/Users/k/Projects", "")).toBe("/Users/k/Projects");
  });
});

describe("defaultParent", () => {
  test("is wherever this person already keeps projects", () => {
    const repos = [repo("a", "/Users/k/Projects/a"), repo("b", "/Users/k/Projects/b"), repo("c", "/opt/c")];
    expect(defaultParent(repos, null, HOME)).toBe("~/Projects");
  });

  test("does not assume a Projects folder: it follows whatever is actually there", () => {
    const repos = [repo("a", "/opt/src/a"), repo("b", "/opt/src/b")];
    expect(defaultParent(repos, null, HOME)).toBe("/opt/src");
  });

  test("a tie goes to the open project's folder, and is stable without one", () => {
    const repos = [repo("a", "/opt/x/a"), repo("b", "/opt/y/b")];
    expect(defaultParent(repos, "b", HOME)).toBe("/opt/y");
    expect(defaultParent(repos, null, HOME)).toBe("/opt/x"); // first by name, not by registration order
  });

  test("never offers a folder the home folder sits in: its other folders are not projects", () => {
    // a home folder that is itself a repository, dotfiles and all
    const dotfiles = [repo("a", HOME)];
    expect(defaultParent(dotfiles, "a", HOME)).toBe("~/Projects");
    // once a project is kept somewhere of its own, that is where the next one goes
    expect(defaultParent([...dotfiles, repo("b", "/Users/k/code/b")], "a", HOME)).toBe("~/code");
    expect(defaultParent([...dotfiles, repo("b", "/srv/code/b")], "a", HOME)).toBe("/srv/code");
    // the home folder itself is still a place to keep them, and so is a folder that only starts like it
    expect(defaultParent([repo("a", "/Users/k/a")], null, HOME)).toBe("~");
    expect(defaultParent([repo("a", "/Users/a")], null, "/Users-k/k")).toBe("/Users");
    // before the daemon has said where home is, nothing is ruled out
    expect(defaultParent(dotfiles, null, "")).toBe("/Users");
  });

  test("with no project to learn from, offers the Projects folder a first project goes in", () => {
    expect(defaultParent([], null, HOME)).toBe("~/Projects");
  });
});

describe("gitUrl", () => {
  test("names the folder git itself would have made", () => {
    expect(gitUrl("https://github.com/x/y")).toEqual({ url: "https://github.com/x/y", name: "y" });
    expect(gitUrl("https://github.com/x/y.git")?.name).toBe("y");
    expect(gitUrl("git@github.com:x/y.git")?.name).toBe("y");
    expect(gitUrl("ssh://git@github.com/x/y.git")?.name).toBe("y");
    expect(gitUrl("https://gitlab.com/group/sub/thing")?.name).toBe("thing");
  });

  test("survives the ways a pasted URL is untidy", () => {
    expect(gitUrl("https://github.com/x/y/")?.name).toBe("y");
    expect(gitUrl("  https://github.com/x/y  ")?.url).toBe("https://github.com/x/y");
    expect(gitUrl("https://github.com/x/y?tab=readme")?.name).toBe("y");
  });

  test("is not a path matcher: those belong to the picker's other branch", () => {
    expect(gitUrl("~/Projects/foo")).toBeNull();
    expect(gitUrl("/Users/k/foo")).toBeNull();
    expect(gitUrl("foo")).toBeNull();
    expect(gitUrl("")).toBeNull();
  });

  test("does not try to know which URLs are real repos", () => {
    // an owner page is not a repo, and is left as typed: git says so at clone time, in its own words
    expect(gitUrl("https://github.com/x/")?.name).toBe("x");
    expect(gitUrl("https://git.example.com/x/y/tree/dev")?.name).toBe("dev");
  });

  test("a page copied from the address bar is read back to the repository it is on", () => {
    const repo = { url: "https://github.com/x/y", name: "y" };
    expect(gitUrl("https://github.com/x/y/pull/12")).toEqual(repo);
    expect(gitUrl("https://github.com/x/y/issues/3#issuecomment-1")).toEqual(repo);
    expect(gitUrl("https://github.com/x/y/actions")).toEqual(repo);
    expect(gitUrl("https://github.com/x/y/commit/abc123")).toEqual(repo);
    expect(gitUrl("https://github.com/x/y.git/pulls")?.url).toBe("https://github.com/x/y.git");
  });

  test("a page on a branch names that branch", () => {
    expect(gitUrl("https://github.com/x/y/tree/feat/thing")).toEqual({
      url: "https://github.com/x/y",
      name: "y",
      branch: "feat/thing",
    });
    expect(gitUrl("https://github.com/x/y/blob/dev/src/a.ts")?.branch).toBe("dev");
    expect(gitUrl("https://github.com/x/y/commits/dev")?.branch).toBe("dev");
    expect(gitUrl("https://github.com/x/y/tree/release%2F1.0")?.branch).toBe("release/1.0");
    expect(gitUrl("https://github.com/x/y/tree/")).toEqual({ url: "https://github.com/x/y", name: "y" });
  });

  test("the scheme a browser's address bar drops is put back", () => {
    expect(gitUrl("github.com/x/y")).toEqual({ url: "https://github.com/x/y", name: "y" });
    expect(gitUrl("github.com/x/y/tree/dev")?.branch).toBe("dev");
    expect(gitUrl("git.example.com/x/y")?.url).toBe("https://git.example.com/x/y");
    // no dot, no host: a name with a slash in it is nothing to offer
    expect(gitUrl("x/y")).toBeNull();
  });

  test("GitLab keeps its subgroups, and reads its pages past the dash", () => {
    expect(gitUrl("https://gitlab.com/group/sub/thing/-/tree/dev")).toEqual({
      url: "https://gitlab.com/group/sub/thing",
      name: "thing",
      branch: "dev",
    });
    expect(gitUrl("https://gitlab.com/group/sub/thing/-/merge_requests/4")?.url).toBe(
      "https://gitlab.com/group/sub/thing",
    );
    expect(gitUrl("https://gitlab.com/group/sub/thing/-/blob/dev/README.md")?.branch).toBe("dev");
  });

  test("Codeberg reads Gitea's src pages", () => {
    expect(gitUrl("https://codeberg.org/x/y/src/branch/dev/src/a.ts")).toEqual({
      url: "https://codeberg.org/x/y",
      name: "y",
      branch: "dev",
    });
    expect(gitUrl("https://codeberg.org/x/y/src/commit/abc")).toEqual({ url: "https://codeberg.org/x/y", name: "y" });
  });

  test("rejects a URL that leaves no folder name at all", () => {
    expect(gitUrl("https://github.com/x/.git")).toBeNull();
  });
});

describe("repoAddress", () => {
  test("a page on a host that holds only repositories is one", () => {
    expect(repoAddress("github.com/you/repo")).toEqual({ url: "https://github.com/you/repo", name: "repo" });
    expect(repoAddress("https://github.com/toyon-dev/toyon/tree/main")).toEqual({
      url: "https://github.com/toyon-dev/toyon",
      name: "toyon",
      branch: "main",
    });
    expect(repoAddress("https://gitlab.com/group/sub/thing")?.name).toBe("thing");
    expect(repoAddress("https://codeberg.org/x/y")?.name).toBe("y");
    expect(repoAddress("https://bitbucket.org/x/y/src/main/")?.name).toBe("y");
    expect(repoAddress("https://bitbucket.org/x/y/branch/feat/thing")?.branch).toBe("feat/thing");
  });

  test("so is an address ending in .git, and the forms only git uses", () => {
    expect(repoAddress("https://git.example.com/team/app.git")?.name).toBe("app");
    expect(repoAddress("git@github.com:toyon-dev/toyon.git")?.name).toBe("toyon");
    expect(repoAddress("ssh://git@host.example/x/y")?.name).toBe("y");
    expect(repoAddress("git://host.example/x/y")?.name).toBe("y");
  });

  test("a link to any other page is a link, which is a thing people paste into a message", () => {
    expect(repoAddress("https://stripe.com/pricing")).toBeNull();
    expect(repoAddress("linear.app/features")).toBeNull();
    expect(repoAddress("https://git.example.com/x/y/tree/dev")).toBeNull();
  });

  test("an address half typed is not one yet: an owner with no repository names nothing", () => {
    expect(repoAddress("github.com/t")).toBeNull();
    expect(repoAddress("github.com/toyon-dev/")).toBeNull();
    expect(repoAddress("https://github.com/")).toBeNull();
  });

  test("words around it make it a message", () => {
    expect(repoAddress("https://github.com/a/b add dark mode")).toBeNull();
    expect(repoAddress("make it like https://github.com/a/b")).toBeNull();
    expect(repoAddress("  https://github.com/a/b  ")?.name).toBe("b");
    expect(repoAddress("")).toBeNull();
    expect(repoAddress("me@example.com")).toBeNull();
  });
});

describe("projectNameFrom", () => {
  test("the first two words that say what it is", () => {
    expect(projectNameFrom("a recipe app for my family")).toBe("recipe-app");
    expect(projectNameFrom("I want to build a todo list")).toBe("todo-list");
    expect(projectNameFrom("Budget tracker!")).toBe("budget-tracker");
    expect(projectNameFrom("chess")).toBe("chess");
  });

  test("nothing to name it by gives nothing", () => {
    expect(projectNameFrom("")).toBe("");
    expect(projectNameFrom("please make me a")).toBe("");
    expect(projectNameFrom("???")).toBe("");
  });

  test("a name it gives is always one a project can have", () => {
    for (const m of ["a recipe app", "café menü", "v2 of the 3d viewer", "x".repeat(300), "--help me", ".env reader"]) {
      const name = projectNameFrom(m);
      expect(name).not.toBe("");
      expect(projectNameError(name)).toBeNull();
    }
    expect(projectNameFrom("café menü")).toBe("café-menü");
  });
});

describe("candidateName", () => {
  test("the name, then the name numbered from 2", () => {
    expect(candidateName("recipe-app", 1)).toBe("recipe-app");
    expect(candidateName("recipe-app", 2)).toBe("recipe-app-2");
    expect(candidateName("recipe-app", 3)).toBe("recipe-app-3");
  });
});
