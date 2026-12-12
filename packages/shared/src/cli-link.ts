// `toyon` in a terminal for a person who has only the Mac app: a link on their PATH to the command
// inside the bundle. The link is the app's own CLI, so it is the new version the moment the app
// replaces itself, and the machine has one install with one updater. The app makes it once, on its
// first start, where that takes no password; its Install Command Line Tool makes it on a press.
// It never replaces a `toyon` that is not the app's, and `toyon uninstall` takes it away again.
//
// The node half, kept out of index.ts so the shell's bundle never sees it.

import { accessSync, constants, lstatSync, readlinkSync, rmSync, statSync, symlinkSync } from "node:fs";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

export const LINK_NAME = "toyon";

/** the `toyon` inside some copy of the Mac app, wherever that copy is */
const BUNDLE_COMMAND = /\.app\/Contents\/Resources\/bin\/toyon$/;

/** the `toyon` inside the bundle at `bundle` (a path ending .app) */
export const bundleCommand = (bundle: string): string => join(bundle, "Contents", "Resources", "bin", LINK_NAME);

/** Where the link may be made, in the order tried: the two folders a package manager's commands
 * live in, then the two a person keeps their own in. One counts only when it is on the PATH. */
export const linkDirs = (home: string): string[] => [
  "/usr/local/bin",
  "/opt/homebrew/bin",
  join(home, ".local", "bin"),
  join(home, "bin"),
];

/** what the tests swap for the disk */
export interface LinkFs {
  /** something is at this path: a file, a folder, or a link whose target is gone */
  present: (path: string) => boolean;
  /** where a link points, as it is written; null for anything that is not a link */
  readlink: (path: string) => string | null;
  isDir: (path: string) => boolean;
  writable: (dir: string) => boolean;
  link: (target: string, path: string) => void;
  remove: (path: string) => void;
}

const quiet = <T>(read: () => T, otherwise: T): T => {
  try {
    return read();
  } catch {
    return otherwise; // nothing there, or not ours to read: the same answer for every caller here
  }
};

export const realLinkFs: LinkFs = {
  present: (path) => quiet(() => lstatSync(path) !== null, false),
  readlink: (path) => quiet(() => readlinkSync(path), null),
  isDir: (path) => quiet(() => statSync(path).isDirectory(), false),
  writable: (dir) =>
    quiet(() => {
      accessSync(dir, constants.W_OK);
      return true;
    }, false),
  link: (target, path) => symlinkSync(target, path),
  remove: (path) => rmSync(path, { force: true }),
};

/** the folders of a PATH, each once, in its order */
export const pathDirs = (path: string): string[] => [...new Set(path.split(delimiter).filter((d) => d !== ""))];

/** who put a `toyon` that is not the app's where it is, as far as its path says */
export type Foreign = "npm" | "bun" | "other";

export type LinkState =
  /** a link to this bundle's command */
  | { kind: "linked"; path: string }
  /** a link into a copy of the app that is not this one, or that is gone */
  | { kind: "stale"; path: string }
  /** some other `toyon`: an npm or bun install, or a program of the person's own */
  | { kind: "foreign"; path: string; from: Foreign }
  /** no `toyon` on the PATH; `dir` is where a link can go, or null when no folder takes one */
  | { kind: "absent"; dir: string | null };

function foreignFrom(path: string, target: string | null): Foreign {
  const where = `${path} ${target ?? ""}`;
  if (where.includes("/.bun/")) return "bun";
  if (where.includes("/node_modules/")) return "npm";
  return "other";
}

/** What `toyon` is on this PATH. The first one found is the one a shell would run, so it is the
 * one that counts: a link of ours behind an npm install would never be reached. The bundle's own
 * folder is passed over, since it is on the PATH only inside Toyon's terminal. */
export function linkState(dirs: string[], command: string, home: string, fs: LinkFs = realLinkFs): LinkState {
  const own = dirname(command);
  for (const dir of dirs) {
    if (dir === own) continue;
    const path = join(dir, LINK_NAME);
    if (!fs.present(path)) continue;
    const written = fs.readlink(path);
    const target = written === null ? null : isAbsolute(written) ? written : resolve(dir, written);
    if (target === command) return { kind: "linked", path };
    if (target !== null && BUNDLE_COMMAND.test(target)) return { kind: "stale", path };
    return { kind: "foreign", path, from: foreignFrom(path, target) };
  }
  const dir = linkDirs(home).find((d) => dirs.includes(d) && fs.isDir(d) && fs.writable(d));
  return { kind: "absent", dir: dir ?? null };
}

export type LinkOutcome =
  | { kind: "made"; path: string }
  | { kind: "already"; path: string }
  /** a link to another copy of the app now points at this one */
  | { kind: "moved"; path: string }
  | { kind: "foreign"; path: string; from: Foreign }
  /** nothing was written: `line` is what the person pastes into a terminal to make the link */
  | { kind: "manual"; line: string };

const quoted = (path: string): string => `"${path}"`;

/** the line that makes the link where this account cannot write, for the person to run as root */
function manualLine(command: string, path: string, fs: LinkFs): string {
  const dir = dirname(path);
  const make = `sudo ln -sf ${quoted(command)} ${quoted(path)}`;
  // a new Mac lists /usr/local/bin on its PATH and has no such folder until something makes it
  return fs.isDir(dir) ? make : `sudo mkdir -p ${quoted(dir)} && ${make}`;
}

/** Make `toyon` on the PATH mean this bundle's command. A `toyon` that is not the app's is never
 * replaced: the person removes that install first, or two installs would take turns. */
export function installLink(dirs: string[], command: string, home: string, fs: LinkFs = realLinkFs): LinkOutcome {
  const state = linkState(dirs, command, home, fs);
  switch (state.kind) {
    case "linked":
      return { kind: "already", path: state.path };
    case "foreign":
      return state;
    case "stale": {
      if (!fs.writable(dirname(state.path))) return { kind: "manual", line: manualLine(command, state.path, fs) };
      fs.remove(state.path);
      fs.link(command, state.path);
      return { kind: "moved", path: state.path };
    }
    case "absent": {
      if (state.dir === null) {
        return { kind: "manual", line: manualLine(command, join("/usr/local/bin", LINK_NAME), fs) };
      }
      const path = join(state.dir, LINK_NAME);
      fs.link(command, path);
      return { kind: "made", path };
    }
  }
}

/** every link to this bundle's command in the folders given: what `toyon uninstall` removes */
export function ownLinks(dirs: string[], command: string, fs: LinkFs = realLinkFs): string[] {
  return dirs
    .map((dir) => join(dir, LINK_NAME))
    .filter((path) => {
      const written = fs.readlink(path);
      return written !== null && (isAbsolute(written) ? written : resolve(dirname(path), written)) === command;
    });
}
