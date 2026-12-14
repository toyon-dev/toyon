// Opening the shell: in the Mac app (packages/desktop) when it is installed, in the default
// browser otherwise.

import { spawnSync } from "node:child_process";
import { APP_BUNDLE_ID, DAEMON_DEFAULT_PORT } from "@toyon/shared";
import { type Daemon, port, shellLine } from "./daemon.ts";
import { openUrl } from "./openUrl.ts";

/** where this run of the CLI points: the platform, and the daemon the environment names */
export interface Where {
  platform: string;
  port: number;
  home: string | undefined;
}

const here = (): Where => ({ platform: process.platform, port, home: process.env.TOYON_HOME });

/** a command run for its exit status; null when it could not be run at all */
export type Run = (cmd: string[]) => number | null;

const run: Run = ([file = "", ...args]) => spawnSync(file, args, { stdio: "ignore" }).status;

/** The Mac app shows only the daemon a bare `toyon` reaches: `open -b` hands the app neither
 * TOYON_PORT nor TOYON_HOME, so from a terminal set to another daemon it would come forward on
 * the wrong one. */
export function appReachable(where: Where): boolean {
  return where.platform === "darwin" && where.port === DAEMON_DEFAULT_PORT && where.home === undefined;
}

/** The Mac app, started or brought forward; false when this machine has none, or it could not
 * show this daemon. Launch Services finds the app by its bundle id wherever it was put, and
 * `open` exits 0 once it has it and 1 when no app carries the id. An app already up shows the
 * window it has and starts no second one. */
export function openApp(where: Where = here(), exec: Run = run): boolean {
  if (!appReachable(where)) return false;
  return exec(["open", "-b", APP_BUNDLE_ID]) === 0;
}

/** the shell: in the Mac app when it is installed, in a browser tab otherwise */
export function openShell(daemon: Daemon, app: () => boolean = openApp, tab: (url: string) => void = openUrl): void {
  console.log(shellLine(daemon.url));
  if (!app()) tab(daemon.url);
}

/** A shell up already took what was opened: bring it forward and open nothing new. The Mac app
 * comes forward through its bundle id; a tab in a browser has no handle to take it by, so there
 * the terminal's line is all there is. */
export function focusShell(): void {
  openApp();
}
