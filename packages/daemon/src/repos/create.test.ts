import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sh, tmpRepo } from "../../test/helpers/tmp-repo.ts";
import { UserError } from "../core/errors.ts";
import { GIT, git } from "../git/exec.ts";
import { cloneInto, createRepoDir, initRepoInPlace, isInside, planInPlace, planProject } from "./create.ts";

// Identity comes from global git config, which a project made here may also write to. Point git
// at a config of our own so these tests neither depend on the developer's nor write to it.
let configHome: string;
/** what the account would give, where git's config holds no name or no email */
const ME = { name: "Account Name", email: "account@host.local" };
let savedConfig: string | undefined;

beforeAll(() => {
  configHome = mkdtempSync(join(tmpdir(), "toyon-cfg-"));
  const file = join(configHome, "gitconfig");
  writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
  savedConfig = process.env.GIT_CONFIG_GLOBAL;
  process.env.GIT_CONFIG_GLOBAL = file;
});

afterAll(() => {
  if (savedConfig === undefined) delete process.env.GIT_CONFIG_GLOBAL;
  else process.env.GIT_CONFIG_GLOBAL = savedConfig;
  rmSync(configHome, { recursive: true, force: true });
});

function parentDir(): { parent: string; cleanup: () => void } {
  // realpath because planProject canonicalizes, and on macOS tmpdir() is /var, a symlink to
  // /private/var: without this the assertions would compare the two spellings of one path
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "toyon-create-")));
  return { parent, cleanup: () => rmSync(parent, { recursive: true, force: true }) };
}

describe("planProject", () => {
  test("refuses anything that is not one new leaf under a parent that is there", () => {
    const { parent, cleanup } = parentDir();
    mkdirSync(join(parent, "taken"));
    expect(() => planProject({ parent, name: "taken" })).toThrow(UserError);
    expect(() => planProject({ parent: join(parent, "typo"), name: "x" })).toThrow(UserError);
    expect(() => planProject({ parent, name: "a/b" })).toThrow(UserError);
    expect(() => planProject({ parent, name: ".." })).toThrow(UserError);
    expect(() => planProject({ parent, name: "" })).toThrow(UserError);
    // a file is not a location
    writeFileSync(join(parent, "afile"), "x");
    expect(() => planProject({ parent: join(parent, "afile"), name: "x" })).toThrow(UserError);
    cleanup();
  });
});

describe("a first project's Projects folder", () => {
  test("is the one missing parent that gets made, and only directly under home", async () => {
    const { parent: home, cleanup } = parentDir();
    const projects = join(home, "Projects");
    expect(planProject({ parent: projects, name: "first" }, home)).toEqual({
      parent: projects,
      dir: join(projects, "first"),
      makeParent: true,
    });
    // any other missing parent is still a typo to refuse
    expect(() => planProject({ parent: join(home, "Projcts"), name: "first" }, home)).toThrow(UserError);
    expect(() => planProject({ parent: join(home, "work", "Projects"), name: "first" }, home)).toThrow(UserError);
    const dir = await createRepoDir({ parent: projects, name: "first" }, ME, home);
    expect(sh(dir, GIT, "rev-list", "--count", "HEAD")).toBe("1");
    // and once it is there it is an ordinary parent
    expect(planProject({ parent: projects, name: "second" }, home).makeParent).toBe(false);
    cleanup();
  });
});

describe("isInside", () => {
  test("compares on segment boundaries, so a shared prefix is not containment", () => {
    expect(isInside("/a/b/c", "/a/b")).toBe(true);
    expect(isInside("/a/b", "/a/b")).toBe(true);
    expect(isInside("/a/b", "/a/b/")).toBe(true);
    expect(isInside("/a/bc", "/a/b")).toBe(false);
    expect(isInside("/a", "/a/b")).toBe(false);
  });
});

describe("createRepoDir: create", () => {
  test("makes a repo with one empty commit, in a directory a scaffolder could still use", async () => {
    const { parent, cleanup } = parentDir();
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    expect(dir).toBe(join(parent, "fresh"));
    expect(sh(dir, GIT, "rev-list", "--count", "HEAD")).toBe("1");
    // nothing committed and nothing on disk: create-vite and friends refuse a non-empty folder, and
    // the first agent diff should be entirely the agent's work
    expect(sh(dir, GIT, "ls-files")).toBe("");
    expect(sh(dir, GIT, "status", "--porcelain")).toBe("");
    cleanup();
  });

  test("the commit is load-bearing: a worktree can be branched off the new repo", async () => {
    // this is the whole reason the root commit exists. SparePool.ensure and WorktreeService.create
    // both run `git worktree add <path> <branch>`, which needs a commit to branch from, so without
    // one the repo registers happily and then fails to make any worktree.
    const { parent, cleanup } = parentDir();
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    const branch = sh(dir, GIT, "branch", "--show-current");
    sh(dir, GIT, "worktree", "add", "--detach", join(parent, "wt"), branch);
    expect(existsSync(join(parent, "wt"))).toBe(true);
    cleanup();
  });

  test("respects the person's own init.defaultBranch rather than imposing main", async () => {
    const { parent, cleanup } = parentDir();
    const file = join(configHome, "gitconfig");
    const before = Bun.file(file);
    writeFileSync(file, `${await before.text()}[init]\n\tdefaultBranch = trunk\n`);
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    expect(sh(dir, GIT, "branch", "--show-current")).toBe("trunk");
    writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
    cleanup();
  });

  test("refuses a leaf that already exists, and leaves it alone", async () => {
    const { parent, cleanup } = parentDir();
    mkdirSync(join(parent, "taken"));
    writeFileSync(join(parent, "taken", "mine.txt"), "keep me");
    await expect(createRepoDir({ parent, name: "taken" }, ME)).rejects.toBeInstanceOf(UserError);
    expect(existsSync(join(parent, "taken", "mine.txt"))).toBe(true);
    cleanup();
  });

  test("without a git identity the account's own is written, and the first commit carries it", async () => {
    const { parent, cleanup } = parentDir();
    const file = join(configHome, "gitconfig");
    writeFileSync(file, "[commit]\n\tgpgsign = false\n"); // no user.name or user.email
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    expect(sh(dir, GIT, "log", "-1", "--format=%an <%ae>")).toBe("Account Name <account@host.local>");
    // into the global config, where a typed one goes, so the next project finds it there
    expect(sh(parent, GIT, "config", "--global", "--get", "user.email")).toBe("account@host.local");
    writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
    cleanup();
  });

  test("a name with no email keeps the name and gains only the address", async () => {
    const { parent, cleanup } = parentDir();
    const file = join(configHome, "gitconfig");
    writeFileSync(file, "[user]\n\tname = Mine\n[commit]\n\tgpgsign = false\n");
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    expect(sh(dir, GIT, "log", "-1", "--format=%an <%ae>")).toBe("Mine <account@host.local>");
    writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
    cleanup();
  });

  test("an identity git already has is left alone", async () => {
    const { parent, cleanup } = parentDir();
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    expect(sh(dir, GIT, "log", "-1", "--format=%an <%ae>")).toBe("t <t@t>");
    cleanup();
  });

  test("a name and email git gives by where the repository is count, since that is where the commit is made", async () => {
    const { parent, cleanup } = parentDir();
    const file = join(configHome, "gitconfig");
    const inc = join(configHome, "work.inc");
    writeFileSync(inc, "[user]\n\tname = w\n\temail = w@w\n");
    // no identity of its own: only repositories under the parent have one
    writeFileSync(file, `[commit]\n\tgpgsign = false\n[includeIf "gitdir:${parent}/"]\n\tpath = ${inc}\n`);
    expect((await git(parent, "config", "--get", "user.email")).out).toBe("");
    const dir = await createRepoDir({ parent, name: "fresh" }, ME);
    expect(sh(dir, GIT, "log", "-1", "--format=%ae")).toBe("w@w");
    // and an init in place, the same
    mkdirSync(join(parent, "mine"));
    const mine = await initRepoInPlace({ parent, name: "mine" }, ME);
    expect(sh(mine, GIT, "log", "-1", "--format=%ae")).toBe("w@w");
    writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
    cleanup();
  });
});

describe("createRepoDir: clone", () => {
  test("brings the history and the remote, and needs no commit of our own", async () => {
    const { repo, cleanup: cleanRepo } = tmpRepo();
    const { parent, cleanup } = parentDir();
    // a local path is a valid clone source, so this exercises the real path without a network
    const plan = planProject({ parent, name: "copy" });
    await cloneInto(plan, "copy", repo);
    const dir = plan.dir;
    expect(sh(dir, GIT, "rev-list", "--count", "HEAD")).toBe("1");
    expect(sh(dir, GIT, "ls-files")).toBe("README.md");
    expect(sh(dir, GIT, "remote", "get-url", "origin")).toBe(repo);
    cleanup();
    cleanRepo();
  });

  test("checks out the branch asked for, with the rest of the history still there", async () => {
    const { repo, cleanup: cleanRepo } = tmpRepo();
    const { parent, cleanup } = parentDir();
    sh(repo, GIT, "branch", "feat/thing");
    const plan = planProject({ parent, name: "copy" });
    await cloneInto(plan, "copy", repo, { branch: "feat/thing" });
    expect(sh(plan.dir, GIT, "branch", "--show-current")).toBe("feat/thing");
    expect(sh(plan.dir, GIT, "branch", "-r")).toContain("origin/main");
    // a branch the remote does not have fails in git's words, and leaves nothing behind
    const missing = planProject({ parent, name: "other" });
    await expect(cloneInto(missing, "other", repo, { branch: "nope" })).rejects.toThrow(/nope/);
    expect(existsSync(missing.dir)).toBe(false);
    cleanup();
    cleanRepo();
  });

  test("a source that is not there fails fast, in git's own words, and leaves nothing behind", async () => {
    const { parent, cleanup } = parentDir();
    // NO_PROMPT is what makes this a failure rather than a wait: without it a URL needing a
    // credential opens /dev/tty and hangs a daemon process nobody can see. A hang here is a failure
    // of that guard, and this test would time out rather than pass.
    const plan = planProject({ parent, name: "copy" });
    const failed = cloneInto(plan, "copy", "/definitely/not/a/repo");
    await expect(failed).rejects.toBeInstanceOf(UserError);
    // a toast shows one line, and it should be the reason. git writes progress to stderr too, so
    // without trimming it the message would open with "Cloning into 'copy'..." and bury the fatal.
    await expect(failed).rejects.toThrow(/does not exist/);
    await expect(failed).rejects.not.toThrow(/cloning into/i);
    expect(existsSync(join(parent, "copy"))).toBe(false);
    cleanup();
  });

  test("refuses a leaf that already exists before it reaches the network", async () => {
    const { parent, cleanup } = parentDir();
    mkdirSync(join(parent, "copy"));
    expect(() => planProject({ parent, name: "copy" })).toThrow(UserError);
    cleanup();
  });
});

describe("initRepoInPlace", () => {
  test("makes an empty folder the project where it is, its name and Finder's litter left alone", async () => {
    const { parent, cleanup } = parentDir();
    const dir = join(parent, "My App");
    mkdirSync(dir);
    writeFileSync(join(dir, ".DS_Store"), "");
    expect(await initRepoInPlace({ parent, name: "My App" }, ME)).toBe(dir);
    expect((await git(dir, "rev-list", "--count", "HEAD")).out).toBe("1");
    // the commit tracks nothing, so the litter is still there and still out of the history
    expect(existsSync(join(dir, ".DS_Store"))).toBe(true);
    expect((await git(dir, "ls-tree", "HEAD")).out).toBe("");
    // and excluded locally, so the project reads as untouched and still gets its first-run screen
    expect((await git(dir, "status", "--porcelain", "-uall")).out).toBe("");
    // an install before the scaffold's own .gitignore does not flood the changes list either
    mkdirSync(join(dir, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    expect((await git(dir, "status", "--porcelain", "-uall")).out).toBe("");
    cleanup();
  });

  test("a folder with files in it becomes the project with those files in its first commit", async () => {
    const { parent, cleanup } = parentDir();
    const dir = join(parent, "work");
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "index.html"), "<p>hi</p>\n");
    writeFileSync(join(dir, "notes.txt"), "keep me");
    // an install that ran before any .gitignore stays out of the commit, as it does for a scaffold
    mkdirSync(join(dir, "node_modules", "left-pad"), { recursive: true });
    writeFileSync(join(dir, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
    expect(await initRepoInPlace({ parent, name: "work" }, ME)).toBe(dir);
    expect((await git(dir, "rev-list", "--count", "HEAD")).out).toBe("1");
    // a worktree branched from that commit has the files, which is the point of committing them
    expect((await git(dir, "ls-tree", "-r", "--name-only", "HEAD")).out.split("\n").sort()).toEqual([
      "notes.txt",
      "src/index.html",
    ]);
    expect((await git(dir, "status", "--porcelain", "-uall")).out).toBe("");
    expect(existsSync(join(dir, "node_modules", "left-pad", "index.js"))).toBe(true);
    cleanup();
  });

  test("a global hook that refuses the files does not refuse the project", async () => {
    // a hooks path in the person's global config runs in a repo git just made; a hook judging the
    // files (copy rules, formatting) must not leave the folder with no way in
    const { parent, cleanup } = parentDir();
    const hooks = join(parent, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\necho 'refused' >&2\nexit 1\n", { mode: 0o755 });
    const file = join(configHome, "gitconfig");
    writeFileSync(
      file,
      `[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n[core]\n\thooksPath = ${hooks}\n`,
    );
    const dir = join(parent, "work");
    mkdirSync(dir);
    writeFileSync(join(dir, "data.json"), '{"title":"scraped"}\n');
    try {
      expect(await initRepoInPlace({ parent, name: "work" }, ME)).toBe(dir);
      expect((await git(dir, "ls-tree", "-r", "--name-only", "HEAD")).out).toBe("data.json");
    } finally {
      writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
      cleanup();
    }
  });

  test("refuses a folder that is already a project, or is not a folder, and touches neither", () => {
    const { parent, cleanup } = parentDir();
    mkdirSync(join(parent, "work"));
    writeFileSync(join(parent, "work", "notes.txt"), "keep me");
    mkdirSync(join(parent, "done", ".git"), { recursive: true });
    expect(() => planInPlace({ parent, name: "done" })).toThrow(/already a project/);
    expect(() => planInPlace({ parent, name: "missing" })).toThrow(UserError);
    expect(() => planInPlace({ parent, name: "../work" })).toThrow(UserError);
    expect(existsSync(join(parent, "work", ".git"))).toBe(false);
    cleanup();
  });

  test("without a git identity the folder still becomes a project, labelled with the account's own", async () => {
    const { parent, cleanup } = parentDir();
    mkdirSync(join(parent, "fresh"));
    const file = join(configHome, "gitconfig");
    writeFileSync(file, "[commit]\n\tgpgsign = false\n"); // no user.name or user.email
    const dir = await initRepoInPlace({ parent, name: "fresh" }, ME);
    expect(sh(dir, GIT, "log", "-1", "--format=%an <%ae>")).toBe("Account Name <account@host.local>");
    writeFileSync(file, "[user]\n\tname = t\n\temail = t@t\n[commit]\n\tgpgsign = false\n");
    cleanup();
  });
});
