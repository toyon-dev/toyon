// `toyon uninstall`: everything toyon put on the machine, listed first and removed only after a
// yes. The worktrees go through git so each repo's worktree list is left clean; the branches
// toyon made are the person's work and stay, said in so many words. The npm package itself is
// npm's to remove.

import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { APP_BUNDLE_ID, appBundleOf, DAEMON_FILES, LSREGISTER } from "@toyon/shared";
import { bundleCommand, linkDirs, ownLinks, pathDirs } from "@toyon/shared/cli-link";
import { gitBinary } from "@toyon/shared/tool-path";
import { alive, health, home, readPid } from "./daemon.ts";
import { here, method } from "./layout.ts";
import { confirm } from "./prompt.ts";
import { stop } from "./stop.ts";

interface Persisted {
  repos?: Array<{ id: string; path: string; name?: string }>;
  worktrees?: Array<{ id: string; repoId: string; path: string; branch?: string; kind?: string }>;
}

function readState(): Persisted {
  const file = join(home, DAEMON_FILES.state);
  if (!existsSync(file)) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Persisted;
  } catch {
    // a torn state file still leaves the home directory to remove
    return {};
  }
}

async function git(cwd: string, ...args: string[]): Promise<boolean> {
  try {
    const p = Bun.spawn([gitBinary(), ...args], { cwd, stdout: "ignore", stderr: "pipe" });
    await p.exited;
    return p.exitCode === 0;
  } catch {
    return false;
  }
}

export async function uninstall(opts: { yes: boolean }): Promise<number> {
  const state = readState();
  const repos = state.repos ?? [];
  const worktrees = (state.worktrees ?? []).filter((w) => w.kind !== "main");
  // the hidden helper the daemon wrote: inside the home, so it goes with it, but macOS has it on
  // record as the opener for toyon: links and must be told
  const helper = join(home, DAEMON_FILES.helper);
  const links = commandLinks();
  const branches = worktrees.map((w) => w.branch).filter((b): b is string => !!b && b.startsWith("toyon/"));

  console.log("toyon uninstall removes:");
  console.log(
    `  ${home}  (state, transcripts, agent adapters, ${worktrees.length} worktree director${worktrees.length === 1 ? "y" : "ies"})`,
  );
  for (const w of worktrees) {
    const repo = repos.find((r) => r.id === w.repoId);
    console.log(`    ${w.path}  (worktree of ${repo?.path ?? "?"})`);
  }
  if (existsSync(helper)) console.log(`  ${helper}  (the hidden helper that starts Toyon from the Dock app)`);
  for (const path of links) console.log(`  ${path}  (the toyon command: a link into the app)`);
  console.log("and stops the daemon if it is running.");
  console.log(
    "it keeps: your repos, every branch Toyon made" +
      (branches.length ? ` (${branches.length} under toyon/)` : "") +
      ", and Toyon's settings in each repo (.toyon/ or toyon.json).",
  );
  if (!opts.yes && !(await confirm("continue?"))) {
    console.log("nothing removed");
    return 1;
  }

  if ((await health()) || (readPid() !== null && alive(readPid()!))) await stop();

  // through git, so the repo forgets the worktree rather than keeping a dangling entry
  for (const w of worktrees) {
    const repo = repos.find((r) => r.id === w.repoId);
    if (repo && existsSync(repo.path)) {
      const ok = await git(repo.path, "worktree", "remove", "--force", w.path);
      if (!ok && existsSync(w.path)) rmSync(w.path, { recursive: true, force: true });
      await git(repo.path, "worktree", "prune");
    } else if (existsSync(w.path)) {
      rmSync(w.path, { recursive: true, force: true });
    }
  }
  if (existsSync(helper)) {
    try {
      await Bun.spawn([LSREGISTER, "-u", helper], { stdout: "ignore", stderr: "ignore" }).exited;
    } catch {
      // not macOS, or the tool moved: Launch Services drops a bundle it cannot find on its own
    }
  }
  rmSync(home, { recursive: true, force: true });
  if (method === "app") {
    removeAppData();
    for (const path of links) {
      try {
        rmSync(path);
      } catch {
        // made with sudo, in a folder this account cannot write to: it takes sudo to remove too
        console.log(`could not remove ${path}. Run: sudo rm "${path}"`);
      }
    }
    // the app is the thing this command is running from, and the person's to put in the Trash
    console.log("removed. To remove the app, move Toyon from Applications to the Trash.");
    return 0;
  }
  console.log("removed. `npm uninstall -g toyon` removes the command itself.");
  return 0;
}

/** The `toyon` links on the person's PATH that point at this app's own command, made by the app's
 * Install Command Line Tool. Looked for on the PATH this ran with and in the folders the app
 * makes one in; a link to another copy of the app, or an npm install's command, is not ours. */
function commandLinks(): string[] {
  const bundle = appBundleOf(here);
  if (method !== "app" || bundle === null) return [];
  const dirs = [...new Set([...pathDirs(process.env.PATH ?? ""), ...linkDirs(homedir())])];
  return ownLinks(dirs, bundleCommand(bundle));
}

/** What the Mac app keeps outside Toyon's home, in the places macOS gives every app: its window's
 * state and its pages' storage, and what its updater fetched. */
function removeAppData(): void {
  const library = join(homedir(), "Library");
  rmSync(join(library, "Application Support", "Toyon"), { recursive: true, force: true });
  const caches = join(library, "Caches");
  let names: string[] = [];
  try {
    names = readdirSync(caches);
  } catch {
    // no caches folder to look in
  }
  for (const name of names) {
    if (name.startsWith(APP_BUNDLE_ID)) rmSync(join(caches, name), { recursive: true, force: true });
  }
}
