import {
  type ClientMsg,
  canArchive,
  isMain,
  isOwned,
  type PendingRepo,
  type RepoInfo,
  type WorktreeStatus,
} from "@toyon/shared";
import { splitTypedPath } from "../../surfaces/overlays/projectPicker.ts";
import { openOut } from "../../ui/links.ts";
import { grouped, type MenuEntry, type MenuItem } from "../../ui/menu.ts";
import type { Store } from "../context.tsx";
import { copyText, type Deps } from "./deps.ts";
import { daemonHost, revealItems } from "./editor.ts";

/** Open a project the daemon is about to add, registered or made: `open-repo` first, so this tab,
 * and only this tab, adopts the project that arrives in answer to the message. */
export function openProject(
  { sock, dispatch }: Deps,
  msg: Extract<ClientMsg, { t: "register-repo" | "create-repo" }>,
): void {
  dispatch({ a: "open-repo" });
  sock?.send(msg);
}

/** Spend the send the new-project view asked of this worktree's composer: true for one caller
 * alone. The flag is read off the store as it stands and cleared in the same step, never taken
 * from a render. An effect can run twice over one render (StrictMode mounts every effect twice),
 * and a flag held in its closure would still read as set the second time. */
export function takeAutoSend(store: Pick<Store, "getState" | "dispatch">, id: string): boolean {
  if (store.getState().autoSend !== id) return false;
  store.dispatch({ a: "auto-sent" });
  return true;
}

/** A folder that is no project yet becomes one where it is and opens, its files in the first
 * commit. The picker's row and the form's open button are the two ways to it. */
export function initProject(deps: Deps, path: string): void {
  const { parent, name } = splitTypedPath(path);
  openProject(deps, { t: "create-repo", mode: "init", parent, name });
}

/** a clone still running: stop it. The same verb as the import pane's button, which is the only
 * other place it lives. */
export function importItems(p: PendingRepo, { sock, dispatch }: Deps): MenuEntry[] {
  return [
    {
      id: `cancel-import:${p.id}`,
      label: p.error ? "dismiss" : "stop the clone",
      danger: !p.error,
      onClick: () => {
        sock?.send({ t: "cancel-import", id: p.id });
        dispatch({ a: "watch-import", id: null });
      },
    },
  ];
}

/** `owner/repo` out of a repo's page on GitHub: what the repo is called there */
export const githubSlug = (page: string) => page.replace(/^https:\/\/github\.com\//, "");

/** a project: switch to it or to its page on GitHub, find it on disk, then change how it runs or
 * take it off the list. The menu is always about one project (its row, the pill), so the lines do
 * not repeat its name; the palette appends it. The setup pane is the form over the project's
 * settings file, and the detail names that file, since it is the thing a person would otherwise
 * go looking for. A forget archives the project's worktrees first, so the question names how
 * many, since that is what the press costs. */
export function projectItems(
  r: RepoInfo,
  activeRepoId: string | null,
  { sock, dispatch }: Deps,
  rows: readonly WorktreeStatus[],
  /** the phone frame, which has nowhere to paste a path */
  phone: boolean,
): MenuEntry[] {
  const tasks = rows.filter((w) => isOwned(w) && w.worktree.repoId === r.id && canArchive(w.worktree)).length;
  const go: MenuItem[] = [];
  if (r.id !== activeRepoId) {
    go.push({
      id: `repo:${r.id}`,
      label: `switch to ${r.name}`,
      onClick: () => dispatch({ a: "activate-repo", id: r.id }),
    });
  }
  if (r.github) {
    const page = r.github;
    go.push({
      id: `github:${r.id}`,
      label: "open on GitHub",
      detail: githubSlug(page),
      onClick: () => openOut(page),
    });
  }
  // where it is on disk, shown and copied: the folder is the main row's, so that row is what the
  // daemon is asked to show, and the path is the one thing about a project the switcher never says
  const main = rows.filter(isOwned).find((w) => w.worktree.repoId === r.id && isMain(w.worktree));
  const where: MenuItem[] = revealItems(
    main && (() => sock?.send({ t: "reveal", worktreeId: main.worktree.id })),
    daemonHost(sock),
  );
  if (!phone) where.push({ id: `copy-path:${r.id}`, label: "copy path", onClick: () => copyText(r.path) });
  const manage: MenuItem[] = [
    {
      id: `setup:${r.id}`,
      label: "project settings…",
      detail: r.configFile,
      onClick: () => dispatch({ a: "open", overlay: { kind: "setup", repoId: r.id } }),
    },
    {
      id: `forget:${r.id}`,
      label: "forget project…",
      danger: true,
      onClick: () => {
        if (window.confirm(forgetQuestion(r.name, tasks))) sock?.send({ t: "forget-repo", repoId: r.id });
      },
    },
  ];
  return grouped([go, where, manage]);
}

/** what forgetting costs, with the worktrees it archives on the way when there are any */
export function forgetQuestion(name: string, tasks: number): string {
  const archived =
    tasks === 0
      ? ""
      : `Its ${tasks === 1 ? "worktree is" : `${tasks} worktrees are`} archived first, with the chats, commits and uncommitted changes kept. `;
  return `Forget ${name}?\n\n${archived}Its procs stop, it leaves the project list, and the chat on main is deleted. The checkout is not touched, and archived worktrees come back when you open it again.`;
}
