import { describe, expect, test } from "bun:test";
import {
  bundleBin,
  gitBinary,
  isStub,
  placeBundle,
  shellCommand,
  shellInteractive,
  stubbed,
  toolPath,
  whichTool,
} from "./tool-path.ts";

const BIN = "/Applications/Toyon.app/Contents/Resources/bin";
const CLT_GIT = "/Library/Developer/CommandLineTools/usr/bin/git";
const files = (...have: string[]) => {
  const set = new Set(have);
  return (file: string) => set.has(file);
};

describe("bundleBin", () => {
  test("is the variable, and null on an install that carries no tools", () => {
    expect(bundleBin({ TOYON_BUNDLE_BIN: BIN })).toBe(BIN);
    expect(bundleBin({})).toBeNull();
    expect(bundleBin({ TOYON_BUNDLE_BIN: "" })).toBeNull();
  });
});

describe("stubbed", () => {
  test("a Mac with no developer directory holding a git", () => {
    expect(stubbed({ platform: "darwin", env: {}, exists: files("/usr/bin/git") })).toBe(true);
  });

  test("not with the command line tools, Xcode, or where xcode-select points", () => {
    for (const git of [
      CLT_GIT,
      "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
      "/var/db/xcode_select_link/usr/bin/git",
    ]) {
      expect(stubbed({ platform: "darwin", env: {}, exists: files(git) })).toBe(false);
    }
  });

  test("DEVELOPER_DIR counts as xcrun counts it", () => {
    const probe = { platform: "darwin", exists: files("/opt/Xcode-beta.app/Contents/Developer/usr/bin/git") };
    expect(stubbed({ ...probe, env: { DEVELOPER_DIR: "/opt/Xcode-beta.app/Contents/Developer" } })).toBe(false);
    expect(stubbed({ ...probe, env: {} })).toBe(true);
  });

  test("never off macOS", () => {
    expect(stubbed({ platform: "linux", env: {}, exists: files() })).toBe(false);
  });
});

describe("isStub", () => {
  test("Apple's developer commands in /usr/bin, on a machine without the tools", () => {
    expect(isStub("/usr/bin/git", true)).toBe(true);
    expect(isStub("/usr/bin/python3", true)).toBe(true);
    expect(isStub("/usr/bin/c++", true)).toBe(true);
  });

  test("not with the tools, not elsewhere, and not what /usr/bin really holds", () => {
    expect(isStub("/usr/bin/git", false)).toBe(false);
    expect(isStub("/opt/homebrew/bin/git", true)).toBe(false);
    expect(isStub("/usr/bin/env", true)).toBe(false);
    expect(isStub("/usr/bin/python3/x", true)).toBe(false);
  });
});

describe("whichTool", () => {
  test("the first directory on PATH that holds the name", () => {
    const exists = files("/usr/bin/python3", "/usr/local/bin/python3");
    expect(whichTool("python3", "/opt/x:/usr/local/bin:/usr/bin", exists)).toBe("/usr/local/bin/python3");
    expect(whichTool("node", "/usr/local/bin:/usr/bin", exists)).toBeNull();
  });

  test("a path is itself, and an empty entry is not the current directory", () => {
    const exists = files("/usr/bin/python3", "python3");
    expect(whichTool("/usr/bin/python3", "", exists)).toBe("/usr/bin/python3");
    expect(whichTool("./python3", "/usr/bin", exists)).toBeNull();
    expect(whichTool("python3", ":", exists)).toBeNull();
  });
});

describe("toolPath", () => {
  const PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";

  test("unchanged with no bundle", () => {
    expect(toolPath(PATH, null, false)).toBe(PATH);
    expect(toolPath(PATH, null, true)).toBe(PATH);
  });

  test("last where the machine has developer tools, so the person's own win", () => {
    expect(toolPath(PATH, BIN, false)).toBe(`${PATH}:${BIN}`);
  });

  test("directly before /usr/bin where it holds placeholders", () => {
    expect(toolPath(PATH, BIN, true)).toBe(`/opt/homebrew/bin:/usr/local/bin:${BIN}:/usr/bin:/bin`);
  });

  test("last when stubbed and PATH has no /usr/bin", () => {
    expect(toolPath("/opt/x:/bin", BIN, true)).toBe(`/opt/x:/bin:${BIN}`);
    expect(toolPath("", BIN, true)).toBe(BIN);
  });

  test("placing twice equals placing once", () => {
    for (const isStubbed of [true, false]) {
      const once = toolPath(PATH, BIN, isStubbed);
      expect(toolPath(once, BIN, isStubbed)).toBe(once);
    }
  });

  test("a placement moves when the machine gains developer tools", () => {
    expect(toolPath(toolPath(PATH, BIN, true), BIN, false)).toBe(`${PATH}:${BIN}`);
  });
});

describe("placeBundle", () => {
  test("does nothing with no bundle", () => {
    const env = { PATH: "/usr/bin:/bin" };
    placeBundle(env, true);
    expect(env).toEqual({ PATH: "/usr/bin:/bin" });
  });

  test("places the bundle and gives a process without a locale UTF-8", () => {
    const env: Record<string, string | undefined> = { PATH: "/usr/bin:/bin", TOYON_BUNDLE_BIN: BIN };
    placeBundle(env, true);
    expect(env.PATH).toBe(`${BIN}:/usr/bin:/bin`);
    expect(env.LANG).toBe("en_US.UTF-8");
  });

  test("a set locale is left alone, whichever variable holds it", () => {
    for (const name of ["LANG", "LC_ALL", "LC_CTYPE"]) {
      const env: Record<string, string | undefined> = {
        PATH: "/usr/bin",
        TOYON_BUNDLE_BIN: BIN,
        [name]: "de_DE.UTF-8",
      };
      placeBundle(env, false);
      expect(env[name]).toBe("de_DE.UTF-8");
      expect(name === "LANG" || env.LANG === undefined).toBe(true);
    }
  });
});

describe("gitBinary", () => {
  const mac = (env: Record<string, string | undefined>, ...have: string[]) =>
    gitBinary({ platform: "darwin", env, exists: files(...have) });

  test("TOYON_GIT overrides everything", () => {
    expect(mac({ TOYON_GIT: "/x/git", TOYON_BUNDLE_BIN: BIN }, CLT_GIT)).toBe("/x/git");
  });

  test("off macOS it is the one on PATH", () => {
    expect(gitBinary({ platform: "linux", env: { PATH: "/usr/bin" }, exists: files("/usr/bin/git") })).toBe("git");
  });

  test("the known places first, the command line tools ahead of Homebrew", () => {
    expect(mac({ PATH: "/opt/homebrew/bin:/usr/bin" }, CLT_GIT, "/opt/homebrew/bin/git", "/usr/bin/git")).toBe(CLT_GIT);
    expect(mac({ PATH: "/usr/bin" }, "/opt/homebrew/bin/git", "/usr/bin/git")).toBe("/opt/homebrew/bin/git");
  });

  test("then a git on PATH that is not the placeholder, ahead of the bundle's", () => {
    const env = { PATH: "/usr/bin:/nix/bin", TOYON_BUNDLE_BIN: BIN };
    expect(mac(env, "/usr/bin/git", "/nix/bin/git", `${BIN}/git`)).toBe("/nix/bin/git");
  });

  test("the person's git still wins once the bundle is on PATH ahead of it", () => {
    const env = { PATH: `${BIN}:/usr/bin:/nix/bin`, TOYON_BUNDLE_BIN: BIN };
    expect(mac(env, "/usr/bin/git", "/nix/bin/git", `${BIN}/git`)).toBe("/nix/bin/git");
  });

  test("then the bundle's, where /usr/bin/git is the placeholder", () => {
    const env = { PATH: "/usr/bin:/bin", TOYON_BUNDLE_BIN: BIN };
    expect(mac(env, "/usr/bin/git", `${BIN}/git`)).toBe(`${BIN}/git`);
  });

  test("the shim itself where xcode-select points somewhere of its own", () => {
    const env = { PATH: "/usr/bin:/bin", TOYON_BUNDLE_BIN: BIN };
    expect(mac(env, "/usr/bin/git", "/var/db/xcode_select_link/usr/bin/git", `${BIN}/git`)).toBe("/usr/bin/git");
  });

  test("the bare name when there is nothing to find, bundle or not", () => {
    expect(mac({ PATH: "/usr/bin:/bin" }, "/usr/bin/git")).toBe("git");
    expect(mac({ PATH: "/usr/bin:/bin", TOYON_BUNDLE_BIN: BIN }, "/usr/bin/git")).toBe("git");
  });
});

describe("shellCommand and shellInteractive", () => {
  const env = { SHELL: "/bin/zsh" };
  const bundled = { ...env, TOYON_BUNDLE_BIN: BIN };

  test("a login shell with no bundle, placeholders or not", () => {
    for (const isStubbed of [true, false]) {
      expect(shellCommand("bun test", env, isStubbed)).toEqual(["/bin/zsh", ["-lc", "bun test"]]);
      expect(shellInteractive(env, isStubbed)).toEqual(["/bin/zsh", ["-l"]]);
    }
  });

  test("a login shell with a bundle on a machine that has developer tools", () => {
    expect(shellCommand("bun test", bundled, false)).toEqual(["/bin/zsh", ["-lc", "bun test"]]);
    expect(shellInteractive(bundled, false)).toEqual(["/bin/zsh", ["-l"]]);
  });

  test("no login files with a bundle where /usr/bin holds placeholders", () => {
    expect(shellCommand("bun test", bundled, true)).toEqual(["/bin/zsh", ["-c", "bun test"]]);
    expect(shellInteractive(bundled, true)).toEqual(["/bin/zsh", []]);
  });

  test("sh where SHELL is unset", () => {
    expect(shellCommand("ls", {}, false)).toEqual(["sh", ["-lc", "ls"]]);
    expect(shellInteractive({}, false)).toEqual(["sh", ["-l"]]);
  });
});
