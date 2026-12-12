// Which files of GitHub's portable git the Mac app keeps. The download is about 150 MB unpacked
// and git is about 12 of them: the rest is Git Credential Manager with a .NET runtime of its own,
// git-lfs, scalar, and commands for serving and mailing. Kept by name, so a file a later build
// adds is left out until someone decides it belongs.

import { dirname, join, normalize } from "node:path";

/** the programs, and the shell scripts git runs for the subcommands that are still scripts */
const FILES = new Set([
  "bin/git",
  "etc/gitconfig",
  "libexec/git-core/git",
  "libexec/git-core/git-remote-http",
  "libexec/git-core/git-http-fetch",
  "libexec/git-core/git-sh-i18n--envsubst",
  "libexec/git-core/git-sh-setup",
  "libexec/git-core/git-sh-i18n",
  "libexec/git-core/git-mergetool",
  "libexec/git-core/git-mergetool--lib",
  "libexec/git-core/git-difftool--helper",
  "libexec/git-core/git-submodule",
  "libexec/git-core/git-merge-octopus",
  "libexec/git-core/git-merge-one-file",
  "libexec/git-core/git-merge-resolve",
  "libexec/git-core/git-request-pull",
  "libexec/git-core/git-filter-branch",
  "libexec/git-core/git-quiltimport",
  "libexec/git-core/git-web--browse",
]);

/** whole folders: one script per merge tool, and what a new repository starts from */
const FOLDERS = ["libexec/git-core/mergetools/", "share/git-core/templates/"];

/** Whether a path in the unpacked download is kept. `link` is what a symlink points at, null for
 * a plain file. Nearly every subcommand is a link to `git` itself, and a link is kept exactly when
 * what it names is. */
export function keepsGit(path: string, link: string | null): boolean {
  const rel = path.replace(/^\.\//, "");
  if (link !== null) return FILES.has(normalize(join(dirname(rel), link)));
  return FILES.has(rel) || FOLDERS.some((folder) => rel.startsWith(folder));
}
