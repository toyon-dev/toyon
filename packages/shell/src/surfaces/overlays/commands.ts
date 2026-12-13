// Everything the UI can do, as typeable commands: chords first, then the context-menu long tail.
// The ⌘⇧P palette and ⌘P's `>` mode share this list and its matcher, so highlight and score can't drift.
// An entity's actions (a worktree's, a proc's, a project's, the app's own) come from the same
// builders the context menus read, in state/actions/, so a verb exists once and reads the same
// in both; the palette appends whose it is.

import type { OwnedWorktree, RepoInfo } from "@toyon/shared";
import { worktreeChord } from "@toyon/shared";
import { useMemo } from "react";
import { previewBus, toggleMark, togglePick } from "../../app/previewBus.ts";
import { appItems } from "../../state/actions/app.ts";
import { machineItems } from "../../state/actions/machine.ts";
import { procItems } from "../../state/actions/proc.ts";
import { projectItems } from "../../state/actions/project.ts";
import { settingsItems } from "../../state/actions/settings.ts";
import { worktreeItems } from "../../state/actions/worktree.ts";
import {
  useDispatch,
  useMachines,
  useOtherMachines,
  useSock,
  useStore,
  useStoreInstance,
  useUrls,
} from "../../state/context.tsx";
import type { OtherMachine } from "../../state/machines.ts";
import {
  type Action,
  centreStream,
  hasPage,
  previewReload,
  repoById,
  type State,
  worktreeById,
} from "../../state/store.ts";
import { isItem, type MenuEntry } from "../../ui/menu.ts";
import type { DaemonSocket } from "../../ws.ts";
import { attachWidths } from "../center/widths.ts";
import { chord, rowLabel } from "../util.ts";

export type Command = {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
  /** opens a sub-picker: esc there returns to the palette */
  sub?: boolean;
};

/** the other machines the page lists, and what the palette can do about them */
export interface CrossMachine {
  machines: OtherMachine[];
  /** that machine on screen, open on that project */
  switchTo: (origin: string, repoId: string) => void;
  forget: (origin: string) => void;
}

export function buildCommands(
  state: CommandState,
  dispatch: (a: Action) => void,
  sock: DaemonSocket | null,
  active: OwnedWorktree | null,
  repo: RepoInfo | null,
  cross: CrossMachine = { machines: [], switchTo: () => {}, forget: () => {} },
  /** attach a preview's page at the three widths (center/widths.ts): the hook's to give, since it
   * needs the store and this list is built from a slice of it */
  widths: (id: string) => void = () => {},
): Command[] {
  const cmds: Command[] = [];
  const add = (id: string, label: string, run: () => void, hint?: string, sub?: boolean) =>
    cmds.push({ id, label, hint, run, sub });
  /** a menu's items as commands, the rules between groups dropped: an item's topic goes in front
   * and an owner's name is appended, so the line says what kind of thing it is and which project
   * or worktree it is about, and the chord or a string detail becomes the hint. Menu ids are only
   * unique within their menu, and the palette keys its rows by id: the app's "terminal" and a
   * worktree's "terminal" under one key left a stale row in the DOM when the list changed under
   * them, so an owner's items are scoped by it. */
  const addItems = (items: MenuEntry[], owner?: { scope: string; name: string }) => {
    for (const it of items) {
      // a rule is not a command; nor is a verb that cannot run now, or the choice already in effect
      if (!isItem(it) || it.disabled !== undefined || it.checked) continue;
      const hint = it.key ?? (typeof it.detail === "string" ? it.detail : undefined);
      const id = owner ? `${owner.scope}:${it.id}` : it.id;
      const label = it.topic ? `${it.topic}: ${it.label}` : it.label;
      add(id, owner ? `${label} · ${owner.name}` : label, it.onClick, hint, it.sub);
    }
  };
  const deps = { sock, dispatch };
  const wt = active;
  const id = wt?.worktree.id;

  // where to go, the panels and the app's own: the same list a right-click on bare chrome shows,
  // minus the line that opens this palette
  addItems(appItems(state, deps).filter((it) => !isItem(it) || it.id !== "commands"));
  // the open project's own verbs (its settings, forget), each saying which project; the others
  // are listed by name below
  if (repo)
    addItems(projectItems(repo, repo.id, deps, state.rows, state.frame === "phone"), {
      scope: "project",
      name: repo.name,
    });
  // the page's own verbs, for a worktree that has a page: a project with nothing to run has
  // none, and neither has one whose centre is a command in a terminal
  if (id && hasPage(state)) {
    add(
      "pick",
      state.picking === "chat" ? "cancel element picker" : "pick an element for the chat",
      () => togglePick(id, state.picking, dispatch, "chat"),
      chord("pick"),
    );
    add(
      "inspect",
      state.picking === "code" ? "cancel element picker" : "pick an element to open its code",
      () => togglePick(id, state.picking, dispatch, "code"),
      chord("inspect"),
    );
    // a phone has no key to hold and no button for it: this row is the way in there
    add(
      "mark",
      state.marking ? "cancel the picture" : "attach a picture of the page",
      () => toggleMark(id, state.picking, state.marking, dispatch),
      state.frame === "phone" ? undefined : "⌥",
    );
    add("widths", "attach pictures at phone, tablet and desk widths", () => widths(id));
    // the same verb as ⌘R: the frame while the app is up, the app itself while it is down
    const reload = previewReload(state);
    if (reload?.act === "start") {
      add("reload", "start the preview", () => sock?.send({ t: "preview-start", worktreeId: reload.id }));
    } else {
      add("reload", "reload preview", () => previewBus.post(id, { type: "reload" }));
    }
  }

  // the settings card's choices: the same list the gear's right-click shows
  addItems(settingsItems(state, deps));

  if (wt && id) {
    // the active worktree's menu, line for line, each saying whose it is
    const repo = state.repos.find((r) => r.id === wt.worktree.repoId) ?? null;
    addItems(worktreeItems(wt, repo, state, deps, { hostname: state.hostname, palette: true }), {
      scope: "wt",
      name: rowLabel(wt, repo),
    });
    // the centre's command is run again by the reload chord, so its row says so
    const centre = centreStream(state);
    for (const p of wt.procs) addItems(procItems(p, id, deps, p.name === centre ? { key: chord("reload") } : {}));
  }
  state.visible.forEach((w, i) => {
    if (w.worktree.id === id) return;
    // a guest, or a row owed from elsewhere, is another project's: the line says whose, as the
    // rail's mark does
    const other = !!state.activeRepoId && w.repoId !== state.activeRepoId;
    const whose = other ? ` in ${state.repos.find((r) => r.id === w.repoId)?.name ?? w.repoId}` : "";
    add(
      `go:${w.worktree.id}`,
      `switch to ${rowLabel(w, repo)}${whose}`,
      () => dispatch({ a: "activate", id: w.worktree.id }),
      worktreeChord(i, state.visible.length),
    );
  });
  for (const r of state.repos) {
    if (r.id === repo?.id) continue;
    add(`repo:${r.id}`, `switch to project ${r.name}`, () => dispatch({ a: "activate-repo", id: r.id }));
  }
  // the other machines' projects, each saying which machine, and the machine itself to forget
  for (const m of cross.machines) {
    for (const r of m.repos) {
      add(`machine:${m.origin}:${r.id}`, `switch to project ${r.name} on ${m.name}`, () =>
        cross.switchTo(m.origin, r.id),
      );
    }
    add(`forget-machine:${m.origin}`, `forget ${m.name}`, () => cross.forget(m.origin));
  }
  return cmds;
}

/** the fields buildCommands reads — selected one by one so a streaming agent (chat/log updates)
 * does not rebuild the list while ⌘P is open */
export type CommandState = Pick<
  State,
  | "picking"
  | "marking"
  | "layout"
  | "chatSide"
  | "blackGround"
  | "keepAwake"
  | "github"
  | "railOpen"
  | "themePrefs"
  | "themes"
  | "systemDark"
  | "daylight"
  | "rows"
  | "visible"
  | "activeId"
  | "activeRepoId"
  | "repos"
  | "agents"
  | "defaultAgent"
  | "shipping"
  | "remote"
  | "managed"
  | "frame"
  | "self"
  | "archivedPage"
  | "notesPage"
  | "archived"
  | "knocks"
  | "tailscale"
> & {
  /** where the page is open: a worktree's editor and Finder rows only exist on the daemon's machine */
  hostname: string;
};

export function useCommands(): Command[] {
  const dispatch = useDispatch();
  const store = useStoreInstance();
  const sock = useSock();
  const { host } = useUrls();
  const machines = useMachines();
  const others = useOtherMachines();
  const picking = useStore((s) => s.picking);
  const marking = useStore((s) => s.marking);
  const layout = useStore((s) => s.layout);
  const chatSide = useStore((s) => s.chatSide);
  const blackGround = useStore((s) => s.blackGround);
  const keepAwake = useStore((s) => s.keepAwake);
  const github = useStore((s) => s.github);
  const railOpen = useStore((s) => s.railOpen);
  const themePrefs = useStore((s) => s.themePrefs);
  const themes = useStore((s) => s.themes);
  const systemDark = useStore((s) => s.systemDark);
  const daylight = useStore((s) => s.daylight);
  const rows = useStore((s) => s.rows);
  const visible = useStore((s) => s.visible);
  const activeId = useStore((s) => s.activeId);
  const activeRepoId = useStore((s) => s.activeRepoId);
  const repos = useStore((s) => s.repos);
  const agents = useStore((s) => s.agents);
  const defaultAgent = useStore((s) => s.defaultAgent);
  const shipping = useStore((s) => s.shipping);
  const remote = useStore((s) => s.remote);
  const managed = useStore((s) => s.managed);
  const frame = useStore((s) => s.frame);
  const self = useStore((s) => s.self);
  const archivedPage = useStore((s) => s.archivedPage);
  const notesPage = useStore((s) => s.notesPage);
  const archived = useStore((s) => s.archived);
  const knocks = useStore((s) => s.knocks);
  const tailscale = useStore((s) => s.tailscale);
  return useMemo(() => {
    const st: CommandState = {
      picking,
      marking,
      layout,
      chatSide,
      blackGround,
      keepAwake,
      github,
      railOpen,
      themePrefs,
      themes,
      systemDark,
      daylight,
      rows,
      visible,
      activeId,
      activeRepoId,
      repos,
      agents,
      defaultAgent,
      shipping,
      remote,
      managed,
      frame,
      self,
      archivedPage,
      notesPage,
      archived,
      knocks,
      tailscale,
      hostname: host,
    };
    const cross: CrossMachine = {
      machines: others,
      switchTo: (origin, repoId) => {
        machines.get(origin)?.store.dispatch({ a: "activate-repo", id: repoId });
        machines.activate(origin);
      },
      forget: (origin) => {
        const item = machineItems(machines, origin).find((it) => isItem(it) && it.id.startsWith("forget-machine:"));
        if (item && isItem(item)) item.onClick();
      },
    };
    const widths = (id: string) => {
      // on a phone the page has to be the face on screen to be drawn, and the chat is where the
      // pictures are read
      const phone = store.getState().frame === "phone";
      if (phone) dispatch({ a: "screen", to: "preview" });
      void attachWidths(store, id, phone ? () => dispatch({ a: "screen", to: "chat" }) : undefined);
    };
    return buildCommands(st, dispatch, sock, worktreeById(st, activeId), repoById(st, activeRepoId), cross, widths);
  }, [
    picking,
    marking,
    layout,
    chatSide,
    blackGround,
    keepAwake,
    github,
    railOpen,
    themePrefs,
    themes,
    systemDark,
    daylight,
    rows,
    visible,
    activeId,
    activeRepoId,
    repos,
    agents,
    defaultAgent,
    shipping,
    remote,
    managed,
    frame,
    self,
    archivedPage,
    notesPage,
    archived,
    knocks,
    tailscale,
    dispatch,
    store,
    sock,
    host,
    machines,
    others,
  ]);
}

export function filterCommands(commands: Command[], q: string): Command[] {
  const needle = q.trim().toLowerCase();
  if (!needle) return commands;
  const scored: Array<{ c: Command; score: number }> = [];
  for (const c of commands) {
    const s = commandScore(c.label.toLowerCase(), needle);
    if (s > 0) scored.push({ c, score: s });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((x) => x.c);
}

// command labels are prose, not paths: a character may only skip ahead to the start of a word,
// so "theem" can't scavenge t·h·e·e·m out of "switch to you-ve-hit-your-session-limit"
export function commandScore(hay: string, needle: string): number {
  const hits = commandHits(hay, needle);
  if (!hits) return 0;
  let score = 0;
  let streak = 0;
  let prev = -1;
  for (const found of hits) {
    streak = found === prev + 1 ? streak + 1 : 1;
    score += streak + (commandWordStart(hay, found) ? 3 : 0);
    prev = found;
  }
  return score + Math.max(0, 40 - hay.length / 4);
}
// prose-ignore: a character class of the separators a label may contain, including ones a
// user types into a worktree title. Matched against, never shown.
const commandWordStart = (hay: string, i: number) => i === 0 || /[\s:\-–—·/.(]/.test(hay[i - 1]!);

/** positions each needle character lands on under the word-start rule (case-insensitive); null when no match */
export function commandHits(label: string, needle: string): number[] | null {
  const hay = label.toLowerCase();
  const out: number[] = [];
  let hi = 0;
  for (const ch of needle.toLowerCase()) {
    let found = -1;
    if (hay[hi] === ch) found = hi;
    else if (ch === " ")
      found = hay.indexOf(" ", hi); // a typed space lands on the next word gap
    else
      for (let i = hay.indexOf(ch, hi); i !== -1; i = hay.indexOf(ch, i + 1)) {
        if (commandWordStart(hay, i)) {
          found = i;
          break;
        }
      }
    if (found === -1) return null;
    out.push(found);
    hi = found + 1;
  }
  return out;
}

export const byName = (needle: string, ...names: Array<string | undefined>) => {
  const n = needle.trim().toLowerCase();
  return !n || names.some((x) => x?.toLowerCase().includes(n));
};
