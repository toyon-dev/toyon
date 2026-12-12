// Tools Toyon carries for a machine that has none: the Mac app holds a bun and a git, and names
// their directory in TOYON_BUNDLE_BIN. Without that variable nothing here changes a PATH, a shell
// or a locale. The bundle is a fallback and never an override: the person's own tools win wherever
// they exist.
//
// On a Mac without Xcode or the command line tools, /usr/bin/git, python3, make and the compilers
// are Apple's placeholders. Running one fails and opens the "install the command line developer
// tools" dialog on the person's screen, so the callers here find a placeholder by a file test
// and never by running it.
//
// The node half, kept out of index.ts so the shell's bundle never sees it.

import { existsSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

type Env = Record<string, string | undefined>;

/** what the tests swap: the platform, the environment and the file test */
export interface Probe {
  platform?: string;
  env?: Env;
  exists?: (path: string) => boolean;
}

/** the variable the Mac app sets to the directory holding its `bun`, `toyon` and `git` */
export const BUNDLE_BIN_ENV = "TOYON_BUNDLE_BIN";

/** the directory of bundled tools, or null on every install that carries none */
export function bundleBin(env: Env = process.env): string | null {
  return env[BUNDLE_BIN_ENV] || null;
}

/** the developer directories xcrun tries, in its order after DEVELOPER_DIR: the one xcode-select
 * points at, then the two places Apple installs to */
const DEVELOPER_DIRS = [
  "/var/db/xcode_select_link",
  "/Applications/Xcode.app/Contents/Developer",
  "/Library/Developer/CommandLineTools",
];

/** Whether /usr/bin's developer commands are placeholders here: a Mac where no developer
 * directory holds a git. A file test, and nothing is run. */
export function stubbed(probe: Probe = {}): boolean {
  if ((probe.platform ?? process.platform) !== "darwin") return false;
  const env = probe.env ?? process.env;
  const exists = probe.exists ?? existsSync;
  const dirs = env.DEVELOPER_DIR ? [env.DEVELOPER_DIR, ...DEVELOPER_DIRS] : DEVELOPER_DIRS;
  return !dirs.some((dir) => exists(join(dir, "usr/bin/git")));
}

/** the commands in /usr/bin that are placeholders on a Mac without developer tools, as far as
 * Toyon or an agent would reach for one */
export const XCODE_SHIMS: ReadonlySet<string> = new Set([
  "git",
  "python3",
  "pip3",
  "make",
  "clang",
  "cc",
  "gcc",
  "c++",
  "g++",
  "swift",
]);

const SHIM_DIR = "/usr/bin";

const trimSlash = (dir: string) => (dir.length > 1 ? dir.replace(/\/+$/, "") : dir);

/** whether running `file` would open Apple's install dialog rather than run a tool */
export function isStub(file: string, isStubbed: boolean): boolean {
  if (!isStubbed || !file.startsWith(`${SHIM_DIR}/`)) return false;
  return XCODE_SHIMS.has(file.slice(SHIM_DIR.length + 1));
}

/** the first `name` on `path`, as a shell would find it; a name with a slash is itself */
export function whichTool(name: string, path: string, exists: (file: string) => boolean = existsSync): string | null {
  if (name.includes("/")) return isAbsolute(name) && exists(name) ? name : null;
  for (const dir of path.split(delimiter)) {
    if (dir === "") continue;
    const file = join(dir, name);
    if (exists(file)) return file;
  }
  return null;
}

/** `path` with the bundle's directory placed. Where the machine has developer tools it goes last,
 * so everything the person installed wins. Where /usr/bin holds placeholders it goes directly
 * before the first /usr/bin, which shadows the placeholders and nothing the person put ahead of
 * them. The entry is taken out before it is placed, so placing twice equals placing once: a
 * daemon that respawns itself hands its own PATH to the next one. */
export function toolPath(path: string, bin: string | null, isStubbed: boolean): string {
  if (!bin) return path;
  const own = trimSlash(bin);
  const dirs = path === "" ? [] : path.split(delimiter).filter((dir) => trimSlash(dir) !== own);
  const at = isStubbed ? dirs.findIndex((dir) => trimSlash(dir) === SHIM_DIR) : -1;
  dirs.splice(at === -1 ? dirs.length : at, 0, bin);
  return dirs.join(delimiter);
}

/** What a process started with a bundle sets up once, before it spawns anything: the bundle on
 * its PATH, and a UTF-8 locale where it has none. A process opened from Finder has no LANG, and
 * without one the terminal pane and git print non-ASCII names as escapes. A locale the person
 * set, in any of the three variables, is left alone. */
export function placeBundle(env: Env = process.env, isStubbed?: boolean): void {
  const bin = bundleBin(env);
  if (!bin) return;
  env.PATH = toolPath(env.PATH ?? "", bin, isStubbed ?? stubbed({ env }));
  if (!env.LANG && !env.LC_ALL && !env.LC_CTYPE) env.LANG = "en_US.UTF-8";
}

/** where Apple and the two common package managers put a real git, fastest first */
const MAC_GITS = [
  "/Library/Developer/CommandLineTools/usr/bin/git",
  "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
  "/opt/homebrew/bin/git",
  "/usr/local/bin/git",
];

/** The git binary. On macOS `/usr/bin/git` is an xcrun shim: about 3x slower per spawn than the
 * real binary, and under a burst of spawns it can stall on xcrun's cache lock for seconds and
 * abort with SIGTERM; on a Mac without developer tools it is a placeholder that runs nothing. So
 * the real one is found once: the known places, then a git on PATH that is not the placeholder
 * (nix, MacPorts), then the bundled one. TOYON_GIT overrides. It reads the bundle's variable
 * itself, since a module that resolves git at import runs before anything has placed the bundle
 * on PATH. */
export function gitBinary(probe: Probe = {}): string {
  const env = probe.env ?? process.env;
  const exists = probe.exists ?? existsSync;
  if (env.TOYON_GIT) return env.TOYON_GIT;
  if ((probe.platform ?? process.platform) !== "darwin") return "git";
  for (const file of MAC_GITS) if (exists(file)) return file;
  const bin = bundleBin(env);
  const isStubbed = stubbed({ platform: "darwin", env, exists });
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    // the bundle's own directory is passed over: a respawned daemon has it on PATH already, and
    // found there it would beat a git of the person's that sits later
    if (dir === "" || (bin && trimSlash(dir) === trimSlash(bin))) continue;
    const file = join(dir, "git");
    if (exists(file) && !isStub(file, isStubbed)) return file;
  }
  if (bin && exists(join(bin, "git"))) return join(bin, "git");
  return "git";
}

/** Whether a spawned shell must skip the login files: with a bundle on a machine whose /usr/bin
 * holds placeholders. macOS runs path_helper from /etc/zprofile in a login shell, which rebuilds
 * PATH with /usr/bin ahead of everything inherited, the bundle included. Read at each spawn, so
 * a shell opened after the person installs developer tools is a login shell again. */
function plainShell(env: Env, isStubbed?: boolean): boolean {
  return bundleBin(env) !== null && (isStubbed ?? stubbed({ env }));
}

/** the person's shell running one command: a login shell, so PATH is their own */
export function shellCommand(
  command: string,
  env: Env = process.env,
  isStubbed?: boolean,
): [file: string, args: string[]] {
  return [env.SHELL || "sh", [plainShell(env, isStubbed) ? "-c" : "-lc", command]];
}

/** the person's shell at a prompt, for a terminal */
export function shellInteractive(env: Env = process.env, isStubbed?: boolean): [file: string, args: string[]] {
  return [env.SHELL || "sh", plainShell(env, isStubbed) ? [] : ["-l"]];
}
