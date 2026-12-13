// Selector hooks. Each returns a field or a stable constant so a component re-renders only when
// what it reads changes (useSyncExternalStore compares by identity: never build a fresh object here).

import type { ArchivedWorktree, OwnedWorktree, RepoInfo, WorktreeStatus } from "@toyon/shared";
import { useSettled } from "../ui/hooks.ts";
import { useStore } from "./context.tsx";
import { firstWaitSent, firstWaitStage } from "./firstWait.ts";
import {
  activeWorktreeRepoId,
  archivedDrafts,
  archivedPageOf,
  asksSetup,
  centreStream,
  currentTheme,
  foundPageOf,
  hasPage,
  isBare,
  isChatCentred,
  isGreenfield,
  localOf,
  previewIdOf,
  repoById,
  rowById,
  type State,
  type WorktreeLocal,
  worktreeById,
} from "./store.ts";

export const useActiveId = () => useStore((s) => s.activeId);

/** what the managed policy turned off on this machine, for a control to go or grey by */
export const useManaged = () => useStore((s) => s.managed);

/** the socket has been down long enough to be worth saying so. It is down on first paint and for
 * a blink on every reconnect; painting either reads as the app still loading. */
export const useOffline = (): boolean => useSettled(!useStore((s) => s.connected), 900);

/** The daemon has been found down or unreachable, which is more than the blink `useOffline` waits
 * out: a message, a card's answer or a seat verb sent now would wait in the socket's queue and
 * land in a chat that may have moved on, so the controls that send refuse until it answers. A
 * token failure is not this; the screen says so itself. */
export const sendsRefused = (s: Pick<State, "connected" | "connectFailure">): boolean =>
  !s.connected && (s.connectFailure === "down" || s.connectFailure === "blocked");
export const useSendsRefused = (): boolean => useStore(sendsRefused);

/** the active row when toyon owns it: what the chat, the composer and landing read. Null while a
 * found worktree is selected, so nothing that writes or talks to an agent sees one. Its identity
 * changes with every worktrees/proc message. */
export const useActive = (): OwnedWorktree | null => useStore((s) => worktreeById(s, s.activeId));

/** the active row whoever owns it: the title, the pane, the dock and the rail read this one */
export const useActiveRow = (): WorktreeStatus | null => useStore((s) => rowById(s, s.activeId));

export const useRows = () => useStore((s) => s.rows);

/** the active project's owned worktrees in rail order (state/railOrder.ts): what the rail lists and
 * ⌘1-9 count over */
export const useVisibleWorktrees = () => useStore((s) => s.visible);

/** the active project's worktrees that toyon did not create. A separate list from `visible` on
 * purpose: ⌘1-9 and the palette number that one positionally. */
export const useVisibleDiscovered = () => useStore((s) => s.visibleDiscovered);

/** has the discovered section been opened in this project (collapsed by default) */
export const useDiscoveredOpen = (): boolean =>
  useStore((s) => (s.activeRepoId ? (s.discoveredOpen[s.activeRepoId] ?? false) : false));

const NO_ARCHIVED: ArchivedWorktree[] = [];

/** the active project's archived worktrees, newest first; the same empty list until the daemon answers */
export const useVisibleArchived = (): ArchivedWorktree[] =>
  useStore((s) => (s.activeRepoId ? (s.archived[s.activeRepoId] ?? NO_ARCHIVED) : NO_ARCHIVED));

/** has the archived section been opened in this project (collapsed by default) */
export const useArchivedOpen = (): boolean =>
  useStore((s) => (s.activeRepoId ? (s.archivedOpen[s.activeRepoId] ?? false) : false));

/** has the drafts section been opened in this project (collapsed by default) */
export const useDraftsOpen = (): boolean =>
  useStore((s) => (s.activeRepoId ? (s.draftsOpen[s.activeRepoId] ?? false) : false));

/** the active project's archived worktrees that hold a draft, as `archivedDrafts` joins them */
export const useArchivedDrafts = (): string => useStore(archivedDrafts);

/** is the changes list's committed section open in this project (open by default) */
export const useCommittedOpen = (): boolean => useStore((s) => !(s.activeRepoId && s.committedShut[s.activeRepoId]));

/** is the changes list's last turn section open in this project (shut by default) */
export const useTurnOpen = (): boolean => useStore((s) => !!(s.activeRepoId && s.turnOpen[s.activeRepoId]));

/** the archived worktree whose page the centre shows (an element of the list, so its identity holds) */
export const useArchivedPage = (): ArchivedWorktree | null => useStore(archivedPageOf);

/** the found worktree whose page the centre shows (an element of the rows, so its identity holds) */
export const useFoundPage = (): WorktreeStatus | null => useStore(foundPageOf);

/** the rail's project: the one the shell is scoped to (an element of the repos array, so its
 * identity is stable). What is about the rail reads this; what is about the worktree on screen
 * reads `useActiveWorktreeRepo`, since a guest row's project is not the rail's. */
export const useActiveRepo = (): RepoInfo | null => useStore((s) => repoById(s, s.activeRepoId));

/** the project of the worktree on screen: a guest's own, else the rail's (an element of the repos
 * array, so its identity is stable) */
export const useActiveWorktreeRepo = (): RepoInfo | null => useStore((s) => repoById(s, activeWorktreeRepoId(s)));

/** the per-worktree record (the shared EMPTY_LOCAL when unknown, so the identity is stable).
 * Prefer useLocalField: the record's identity changes on every log line and keystroke. */
export const useLocal = (id: string | null | undefined): WorktreeLocal => useStore((s) => localOf(s, id));

/** one field of the per-worktree record; unchanged fields keep their identity across updates */
export const useLocalField = <K extends keyof WorktreeLocal>(id: string | null | undefined, key: K): WorktreeLocal[K] =>
  useStore((s) => localOf(s, id)[key]);

export const useOverlay = () => useStore((s) => s.overlay);

/** the theme to paint right now (an element of the themes array, so its identity is stable) */
export const useTheme = () => useStore(currentTheme);

/** an empty project nobody has spoken to yet: the composer sits in the centre, the chat dock is hidden */
export const useGreenfield = (): boolean => useStore(isGreenfield);

/** the window shows one thing and nothing beside it: the docks, the rail and the panes are hidden */
export const useBare = (): boolean => useStore(isBare);

/** the active project runs nothing: the chat is the centre's view, and the chat dock is gone */
export const useChatCentred = (): boolean => useStore(isChatCentred);

/** the centre shows a page, so what works on one (the picker, the mark, the address bar, zen) is offered */
export const useHasPage = (): boolean => useStore(hasPage);

/** the proc whose terminal the centre shows, by stream name; null for a page or a chat */
export const useCentreStream = (): string | null => useStore(centreStream);

/** the new-project view, while it is up */
export const useNewProject = () => useStore((s) => s.newProject);

/** the window has no hover (app/phone.ts): a surface that shows something on hover offers it
 * another way. Read by either frame; where a component *is* comes from its placement prop. */
export const useTouch = (): boolean => useStore((s) => s.touch);

/** which way the centre is from where a dock stands, for a tip or a float that steps off the dock
 * toward it: a rail row's tip, the chat's chip peek, a changes row's path. The rail and the chat
 * dock share the chat's edge, and the changes dock is the one opposite. */
export const useTowardCentre = (from: "chat" | "changes"): "left" | "right" =>
  useStore((s) => ((s.chatSide === "left") === (from === "chat") ? "right" : "left"));

/** what a first project's first message is waiting on, while it waits (firstWait.ts) */
export const useFirstWait = () => useStore(firstWaitStage);
/** that wait, once the message is sent: the page stands over the chat's own row */
export const useFirstWaitSent = () => useStore(firstWaitSent);

/** the worktree whose composer should send what is in its box: the new-project view's description */
export const useAutoSend = () => useStore((s) => s.autoSend);

/** the new worktree being drafted, while the draft tab is open */
export const useDraft = () => useStore((s) => s.draft);

/** the preview on screen: what the element picker and the page context are about */
export const usePreviewId = () => useStore(previewIdOf);

/** the active worktree's repo while its setup is still to be asked (an element of the repos array):
 * unconfirmed, and not assumed to have nothing to run, which opens on the chat instead */
export const useActiveRepoNeedingSetup = () =>
  useStore((s) => {
    const wt = rowById(s, s.activeId);
    const repo = wt ? s.repos.find((r) => r.id === wt.repoId) : null;
    return asksSetup(repo) ? repo : null;
  });
