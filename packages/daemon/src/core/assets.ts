// Where the shell and the bridge script are, in each layout the daemon runs from. Three today:
// the source tree (`bun run daemon`, dists beside the packages), the npm package (one bundled
// daemon.js with the dists copied next to it), and later a compiled binary with the same
// neighbours. The env overrides exist for the nested toyon-in-toyon case and for tests.

import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export interface Assets {
  shellDist: string;
  bridgeJs: string;
  /** the Dock helper's executable (scripts/stub.ts), built on a Mac; absent where none was */
  helperStub: string;
  /** the entry of the thread the file watches run on (core/watch.ts): a bundle of its own beside
   * the daemon's in the package, the source file in a checkout */
  watchWorker: string;
  /** the CLI's entry, for what runs it on the daemon's behalf (the Dock helper) */
  cliEntry: string;
  /** the checkout the daemon is running from, or null for the npm package, which has no tree
   * behind it and so can never be behind one (core/self.ts) */
  sourceRoot: string | null;
  /** the installed package's package.json, one directory above the entry, which an install
   * replaces under the running daemon; null in the source tree */
  packageJson: string | null;
  /** the release notes: shipped beside the bundles in the package, the tracked file at the root of
   * a checkout. By layout and never by install method, since a cloud image and a nested daemon
   * report no install while running the packaged layout. */
  changelog: string;
  /** Toyon's own manual, the pages a person reads on the site: shipped beside the bundles in the
   * package, the tracked folder at the root of a checkout. An agent is told where it is, so what
   * it reads matches the Toyon that is running. */
  docs: string;
}

/** `here` is the directory of the running entry: packages/daemon/src in the tree, dist/ in the package */
export function locateAssets(here: string, env: NodeJS.ProcessEnv = process.env): Assets {
  const packaged = existsSync(join(here, "shell", "index.html"));
  return {
    shellDist: env.TOYON_SHELL_DIST ?? (packaged ? join(here, "shell") : join(here, "../../shell/dist")),
    bridgeJs: env.TOYON_BRIDGE_JS ?? (packaged ? join(here, "bridge.js") : join(here, "../../bridge/dist/bridge.js")),
    helperStub: packaged ? join(here, "helper-stub") : join(here, "../dist/helper-stub"),
    watchWorker: packaged ? join(here, "watch-worker.js") : join(here, "core/watchWorker.ts"),
    cliEntry: packaged ? join(here, "cli.js") : join(here, "../../cli/src/cli.ts"),
    sourceRoot: packaged ? null : resolve(here, "../../.."),
    packageJson: packaged ? join(here, "..", "package.json") : null,
    changelog: packaged ? join(here, "CHANGELOG.md") : resolve(here, "../../../CHANGELOG.md"),
    docs: packaged ? join(here, "docs") : resolve(here, "../../../docs"),
  };
}

/** How long an old build's chunks are kept once a newer build has landed on top of them. The
 * shell builds with `emptyOutDir: false` so that a tab open across a rebuild can still import the
 * names it booted with; that only works while the files are there, and a tab idle for longer than
 * this has a reload coming for other reasons. Measured against the newest file rather than the
 * clock, so a daemon started weeks after the last build does not throw that build away. */
const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

/** Delete the hashed assets left behind by builds the newest one has outlived, and answer how many
 * went. Only `assets/` is considered: everything Vite fingerprints lands there, and every file
 * outside it (index.html, the icons, the service worker) keeps one name across builds and is
 * overwritten in place. Called at boot, where a directory a rebuild is writing into right now is
 * not a case that can arise. */
export function pruneAssets(shellDist: string): number {
  const dir = join(shellDist, "assets");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0; // nothing built yet, or a packaged layout with no assets dir
  }
  const found: { path: string; mtime: number }[] = [];
  for (const name of names) {
    const path = join(dir, name);
    try {
      found.push({ path, mtime: statSync(path).mtimeMs });
    } catch {
      // vanished between the listing and the stat; nothing to prune
    }
  }
  if (found.length === 0) return 0;
  const newest = Math.max(...found.map((f) => f.mtime));
  let gone = 0;
  for (const f of found) {
    if (newest - f.mtime <= KEEP_MS) continue;
    try {
      rmSync(f.path, { recursive: true, force: true });
      gone++;
    } catch {
      // a file we cannot remove is not worth failing a boot over
    }
  }
  return gone;
}
