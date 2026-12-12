import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fallbackPath, launcherEnv, mergeLoginEnv, type PathSources, parseLoginEnv, shellArgs } from "./loginEnv.ts";

const MARK = "__TOYON_ENV__";
const printed = (entries: string[], before = "", after = "") =>
  `${before}${MARK}${entries.join("\0")}\0${MARK}${after}`;

const sources = (over: Partial<PathSources> = {}): PathSources => ({
  lines: () => [],
  list: () => [],
  exists: () => false,
  home: "/Users/me",
  ...over,
});

describe("shellArgs", () => {
  test("the shells with an interactive profile are asked interactively", () => {
    for (const shell of ["/bin/zsh", "/bin/bash", "/opt/homebrew/bin/fish"]) {
      expect(shellArgs(shell)?.[0]).toBe("-ilc");
    }
  });

  test("a plain POSIX shell is asked as a login shell", () => {
    expect(shellArgs("/bin/sh")?.[0]).toBe("-lc");
  });

  test("a shell whose flags are not known is not asked", () => {
    expect(shellArgs("/usr/local/bin/nu")).toBeNull();
  });
});

describe("parseLoginEnv", () => {
  test("reads the entries between the marks, past a profile's banners", () => {
    const out = printed(["PATH=/opt/homebrew/bin:/usr/bin", "EDITOR=vim"], "Welcome back\n", "\nbye\n");
    expect(parseLoginEnv(out)).toEqual({ PATH: "/opt/homebrew/bin:/usr/bin", EDITOR: "vim" });
  });

  test("a value keeps its newlines and its equals signs", () => {
    expect(parseLoginEnv(printed(["KEY=a\nb=c"]))).toEqual({ KEY: "a\nb=c" });
  });

  test("what the shell's own run set is left out", () => {
    const out = printed(["PWD=/", "OLDPWD=/", "SHLVL=2", "_=/usr/bin/env", "TERM=dumb", "TERM_PROGRAM=x", "A=1"]);
    expect(parseLoginEnv(out)).toEqual({ A: "1" });
  });

  test("no marks, or nothing between them, is no answer", () => {
    expect(parseLoginEnv("command not found")).toBeNull();
    expect(parseLoginEnv(`${MARK}${MARK}`)).toBeNull();
  });
});

describe("fallbackPath", () => {
  test("what was there, then the system's list, then the tool folders that exist", () => {
    const src = sources({
      lines: (f) =>
        f === "/etc/paths" ? ["/usr/local/bin", "/usr/bin", ""] : f.endsWith("tex") ? ["/Library/TeX"] : [],
      list: () => ["tex"],
      exists: (p) => p === "/opt/homebrew/bin" || p === "/Users/me/.bun/bin",
    });
    expect(fallbackPath("/usr/bin:/bin", src)).toBe(
      "/usr/bin:/bin:/usr/local/bin:/Library/TeX:/opt/homebrew/bin:/Users/me/.bun/bin",
    );
  });
});

describe("mergeLoginEnv", () => {
  test("the shell's values win, except the settings that say which daemon this is", () => {
    const merged = mergeLoginEnv(
      { PATH: "/usr/bin", TOYON_PORT: "4190", HOME: "/Users/me" },
      { PATH: "/opt/homebrew/bin:/usr/bin", TOYON_PORT: "4141", EDITOR: "vim" },
    );
    expect(merged).toEqual({
      PATH: "/opt/homebrew/bin:/usr/bin",
      TOYON_PORT: "4190",
      HOME: "/Users/me",
      EDITOR: "vim",
    });
  });
});

describe("mergeLoginEnv: which daemon this is", () => {
  test("a home or a port exported in the profile never reaches the daemon", () => {
    const merged = mergeLoginEnv(
      { PATH: "/usr/bin" },
      { PATH: "/opt/homebrew/bin", TOYON_PORT: "5000", TOYON_HOME: "/elsewhere", TOYON_UPDATES: "off" },
    );
    expect(merged).toEqual({ PATH: "/opt/homebrew/bin", TOYON_UPDATES: "off" });
  });
});

describe("launcherEnv", () => {
  const base = { SHELL: "/bin/zsh", PATH: "/usr/bin:/bin", TOYON_BUNDLE_BIN: "/Applications/Toyon.app/bin" };

  test("the login shell's environment over the app's", async () => {
    const said: string[] = [];
    const env = await launcherEnv(
      base,
      async () => printed(["PATH=/opt/homebrew/bin:/usr/bin", "TOYON_RESOLVING_ENV=1"]),
      (line) => said.push(line),
    );
    expect(env.PATH).toBe("/opt/homebrew/bin:/usr/bin");
    expect(env.TOYON_BUNDLE_BIN).toBe("/Applications/Toyon.app/bin");
    expect(env.TOYON_RESOLVING_ENV).toBeUndefined();
    expect(said).toEqual([]);
  });

  test("the shell is told it is being asked, so a profile can skip what is slow", async () => {
    let seen: string | undefined;
    await launcherEnv(base, async (_shell, _args, env) => {
      seen = env.TOYON_RESOLVING_ENV;
      return printed(["A=1"]);
    });
    expect(seen).toBe("1");
  });

  test("with no shell named in the environment, a real one is still asked", async () => {
    let asked = "";
    const said: string[] = [];
    await launcherEnv(
      { PATH: "/usr/bin:/bin" },
      async (shell) => {
        asked = shell;
        return printed(["A=1"]);
      },
      (line) => said.push(line),
    );
    expect(asked.startsWith("/")).toBe(true);
    expect(said).toEqual([]);
  });

  test("a shell that does not answer leaves a wider PATH and says so once", async () => {
    const said: string[] = [];
    const env = await launcherEnv(
      base,
      async () => null,
      (line) => said.push(line),
      sources({ exists: (p) => p === "/opt/homebrew/bin" }),
    );
    expect(env.PATH).toBe("/usr/bin:/bin:/opt/homebrew/bin");
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("did not answer");
  });

  test("a shell Toyon cannot ask is never run", async () => {
    let asked = false;
    const env = await launcherEnv(
      { ...base, SHELL: "/usr/local/bin/nu" },
      async () => {
        asked = true;
        return "";
      },
      () => {},
      sources(),
    );
    expect(asked).toBe(false);
    expect(env.PATH).toBe("/usr/bin:/bin");
  });
});

describe("launcherEnv, asking a real shell", () => {
  const home = mkdtempSync(join(tmpdir(), "toyon-login-env-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("a profile that leaves a process running does not hold the answer back", async () => {
    // the sleeper inherits the shell's stdout and keeps the pipe open long after the shell is done
    writeFileSync(join(home, ".profile"), "export FROM_PROFILE=yes\nsleep 30 &\n");
    const said: string[] = [];
    const started = performance.now();
    const env = await launcherEnv({ SHELL: "/bin/sh", HOME: home, PATH: "/usr/bin:/bin" }, undefined, (line) =>
      said.push(line),
    );
    expect(env.FROM_PROFILE).toBe("yes");
    expect(said).toEqual([]);
    expect(performance.now() - started).toBeLessThan(3000);
  });
});
