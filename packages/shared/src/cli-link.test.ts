import { describe, expect, test } from "bun:test";
import { bundleCommand, installLink, type LinkFs, linkState, ownLinks, pathDirs } from "./cli-link.ts";

const HOME = "/Users/me";
const COMMAND = bundleCommand("/Applications/Toyon.app");
const PATH = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"];

interface Disk {
  /** a link's path to where it points, as written */
  links?: Record<string, string>;
  files?: string[];
  dirs?: string[];
  writable?: string[];
}

/** a disk the tests can read back: `links` is changed by `link` and `remove` */
function disk(d: Disk): LinkFs & { links: Record<string, string> } {
  const links = { ...d.links };
  return {
    links,
    present: (path) => path in links || (d.files ?? []).includes(path),
    readlink: (path) => links[path] ?? null,
    isDir: (path) => (d.dirs ?? []).includes(path),
    writable: (dir) => (d.writable ?? []).includes(dir),
    link: (target, path) => {
      links[path] = target;
    },
    remove: (path) => {
      delete links[path];
    },
  };
}

describe("pathDirs", () => {
  test("each folder once, in the PATH's order, without the empty entries", () => {
    expect(pathDirs("/a:/b::/a:/c")).toEqual(["/a", "/b", "/c"]);
  });
});

describe("installLink", () => {
  test("the link goes in the first folder on the PATH this account can write to", () => {
    const fs = disk({ dirs: ["/usr/local/bin", "/opt/homebrew/bin"], writable: ["/opt/homebrew/bin"] });
    expect(installLink(PATH, COMMAND, HOME, fs)).toEqual({ kind: "made", path: "/opt/homebrew/bin/toyon" });
    expect(fs.links["/opt/homebrew/bin/toyon"]).toBe(COMMAND);
  });

  test("a folder of the person's own is used only when it is on their PATH", () => {
    const own = { dirs: ["/Users/me/.local/bin"], writable: ["/Users/me/.local/bin"] };
    expect(installLink(PATH, COMMAND, HOME, disk(own)).kind).toBe("manual");
    expect(installLink([...PATH, "/Users/me/.local/bin"], COMMAND, HOME, disk(own))).toEqual({
      kind: "made",
      path: "/Users/me/.local/bin/toyon",
    });
  });

  test("with no folder to write to, nothing is written and the line to paste is given", () => {
    const fs = disk({ dirs: ["/usr/local/bin"] });
    expect(installLink(PATH, COMMAND, HOME, fs)).toEqual({
      kind: "manual",
      line: `sudo ln -sf "${COMMAND}" "/usr/local/bin/toyon"`,
    });
    expect(fs.links).toEqual({});
  });

  test("the line makes /usr/local/bin first on a Mac that has none", () => {
    const out = installLink(PATH, COMMAND, HOME, disk({}));
    expect(out).toEqual({
      kind: "manual",
      line: `sudo mkdir -p "/usr/local/bin" && sudo ln -sf "${COMMAND}" "/usr/local/bin/toyon"`,
    });
  });

  test("a link to this bundle is left as it is", () => {
    const fs = disk({ links: { "/usr/local/bin/toyon": COMMAND }, dirs: ["/usr/local/bin"] });
    expect(installLink(PATH, COMMAND, HOME, fs)).toEqual({ kind: "already", path: "/usr/local/bin/toyon" });
  });

  test("a link to another copy of the app, or to one that is gone, is pointed here", () => {
    const fs = disk({
      links: { "/opt/homebrew/bin/toyon": "/Users/me/Applications/Toyon.app/Contents/Resources/bin/toyon" },
      dirs: ["/opt/homebrew/bin"],
      writable: ["/opt/homebrew/bin"],
    });
    expect(installLink(PATH, COMMAND, HOME, fs)).toEqual({ kind: "moved", path: "/opt/homebrew/bin/toyon" });
    expect(fs.links["/opt/homebrew/bin/toyon"]).toBe(COMMAND);
  });

  test("a stale link where this account cannot write gets the line for that same path", () => {
    const fs = disk({
      links: { "/usr/local/bin/toyon": "/Volumes/Toyon/Toyon.app/Contents/Resources/bin/toyon" },
      dirs: ["/usr/local/bin"],
    });
    expect(installLink(PATH, COMMAND, HOME, fs)).toEqual({
      kind: "manual",
      line: `sudo ln -sf "${COMMAND}" "/usr/local/bin/toyon"`,
    });
  });

  test("an npm install's toyon is never replaced, and is named as npm's", () => {
    const fs = disk({
      links: { "/opt/homebrew/bin/toyon": "../lib/node_modules/toyon/dist/cli.js" },
      dirs: ["/opt/homebrew/bin", "/usr/local/bin"],
      writable: ["/opt/homebrew/bin", "/usr/local/bin"],
    });
    expect(installLink(PATH, COMMAND, HOME, fs)).toEqual({
      kind: "foreign",
      path: "/opt/homebrew/bin/toyon",
      from: "npm",
    });
    expect(fs.links["/opt/homebrew/bin/toyon"]).toBe("../lib/node_modules/toyon/dist/cli.js");
    expect(fs.links["/usr/local/bin/toyon"]).toBeUndefined();
  });

  test("a bun install and a program of the person's own are told apart", () => {
    const bun = disk({ links: { "/Users/me/.bun/bin/toyon": "../install/global/node_modules/toyon/dist/cli.js" } });
    expect(installLink(["/Users/me/.bun/bin", ...PATH], COMMAND, HOME, bun)).toMatchObject({ from: "bun" });
    const script = disk({ files: ["/usr/local/bin/toyon"] });
    expect(installLink(PATH, COMMAND, HOME, script)).toMatchObject({ kind: "foreign", from: "other" });
  });
});

describe("linkState", () => {
  test("the first toyon on the PATH is the one that counts, as it is the one a shell runs", () => {
    const fs = disk({
      links: { "/opt/homebrew/bin/toyon": "../lib/node_modules/toyon/dist/cli.js", "/usr/local/bin/toyon": COMMAND },
    });
    expect(linkState(PATH, COMMAND, HOME, fs).kind).toBe("foreign");
    expect(linkState(["/usr/local/bin", "/opt/homebrew/bin"], COMMAND, HOME, fs).kind).toBe("linked");
  });

  test("the bundle's own folder, on the PATH inside Toyon's terminal, is not a toyon on the PATH", () => {
    const bin = "/Applications/Toyon.app/Contents/Resources/bin";
    const fs = disk({ files: [`${bin}/toyon`], dirs: ["/opt/homebrew/bin"], writable: ["/opt/homebrew/bin"] });
    expect(linkState([bin, ...PATH], COMMAND, HOME, fs)).toEqual({ kind: "absent", dir: "/opt/homebrew/bin" });
  });
});

describe("ownLinks", () => {
  test("only links to this bundle's command, wherever they are", () => {
    const fs = disk({
      links: {
        "/usr/local/bin/toyon": COMMAND,
        "/opt/homebrew/bin/toyon": "../lib/node_modules/toyon/dist/cli.js",
        "/Users/me/bin/toyon": "/Users/me/Applications/Toyon.app/Contents/Resources/bin/toyon",
      },
    });
    expect(ownLinks(["/usr/local/bin", "/opt/homebrew/bin", "/Users/me/bin", "/bin"], COMMAND, fs)).toEqual([
      "/usr/local/bin/toyon",
    ]);
  });
});
