// The Mac app's menus, as plain data. The items that name a chord are built from the shell's own
// chord table and its wording, so a key is written once and a menu item can never drift from the
// shortcut it shows. Electron turns this into the real menu (electron/main.ts).

import { CHORD_LABELS, type ChordId, chordOf } from "@toyon/shared";

/** what an item that is not a chord and not a system role does; the app's main process acts on it */
export type MenuAct =
  | "start"
  | "stop-quit"
  | "check-updates"
  | "restart-update"
  | "install-cli"
  | "reload-shell"
  | "devtools"
  | "help"
  | "notes"
  | "logs";

export type MenuEntry =
  | { kind: "chord"; id: ChordId; label: string; accelerator: string }
  | { kind: "role"; role: string }
  /** `hidden`: not shown until the app has reason to (a restart that would install something) */
  | { kind: "act"; act: MenuAct; label: string; accelerator?: string; hidden?: true }
  | { kind: "separator" };

export interface MenuSection {
  label: string;
  /** the system's own menu, which macOS fills in part itself */
  role?: "appMenu" | "editMenu" | "windowMenu" | "help";
  items: MenuEntry[];
}

/** the words a menu title keeps small */
const SMALL = new Set(["a", "an", "the", "in", "of", "to", "or", "and", "with"]);

/** a shortcut's wording as a menu item: the shell writes its labels in lower case, a Mac menu in
 * title case */
export function menuLabel(id: ChordId): string {
  // the palette's label carries a clause for the card; a menu item is the noun alone
  const text = CHORD_LABELS[id].label.split(",")[0] ?? "";
  return text
    .split(" ")
    .map((w, i) => (i > 0 && SMALL.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

/** named keys as Electron's accelerators spell them */
const KEYS: Record<string, string> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
};

/** A chord as an Electron accelerator. Where the shell advertises an alias inside an app window
 * (⌘N for a new worktree, which no browser tab hands to a page), the menu shows that one. */
export function accelerator(id: ChordId): string {
  const c = chordOf(id);
  const shown = CHORD_LABELS[id].advertise;
  const key = shown && c.aliases?.includes(shown.key) ? shown.key : c.key;
  const name = KEYS[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  const mods = [c.alt ? "Alt" : c.ctrl ? "Ctrl" : "Cmd", ...(c.shift ? ["Shift"] : [])];
  return [...mods, name].join("+");
}

const chord = (id: ChordId, label = menuLabel(id)): MenuEntry => ({
  kind: "chord",
  id,
  label,
  accelerator: accelerator(id),
});
const role = (r: string): MenuEntry => ({ kind: "role", role: r });
const sep: MenuEntry = { kind: "separator" };

export interface MenuOptions {
  /** offer Install Command Line Tool: only a copy of the app that stays where it is does
   * (cliLink.ts) */
  commandLine?: boolean;
}

const appSection = (opts: MenuOptions, settings: boolean): MenuSection => ({
  label: "Toyon",
  role: "appMenu",
  items: [
    role("about"),
    { kind: "act", act: "check-updates", label: "Check for Updates" },
    { kind: "act", act: "restart-update", label: "Restart to Update", hidden: true },
    ...(opts.commandLine
      ? [{ kind: "act", act: "install-cli", label: "Install Command Line Tool" } satisfies MenuEntry]
      : []),
    sep,
    ...(settings ? [chord("keys", "Settings"), sep] : []),
    { kind: "act", act: "start", label: "Start Toyon" },
    sep,
    role("services"),
    sep,
    role("hide"),
    role("hideOthers"),
    role("unhide"),
    sep,
    { kind: "act", act: "stop-quit", label: "Stop Toyon and Quit" },
    role("quit"),
  ],
});

const EDIT: MenuEntry[] = [
  role("undo"),
  role("redo"),
  sep,
  role("cut"),
  role("copy"),
  role("paste"),
  role("pasteAndMatchStyle"),
  role("selectAll"),
];

const ZOOM: MenuEntry[] = [role("resetZoom"), role("zoomIn"), role("zoomOut"), role("togglefullscreen")];

const HELP: MenuSection = {
  label: "Help",
  role: "help",
  items: [
    { kind: "act", act: "help", label: "Toyon Help" },
    { kind: "act", act: "notes", label: "Release Notes" },
    sep,
    { kind: "act", act: "logs", label: "Show Logs" },
  ],
};

/** The roles `reload` and `close` are left out on purpose: ⌘R and ⌘W are the shell's (reload the
 * preview, close a pane), and the system's would reload the whole shell and close the window. */
export function menuTemplate(opts: MenuOptions = {}): MenuSection[] {
  return [
    appSection(opts, true),
    {
      label: "File",
      items: [chord("new"), chord("project"), chord("quick-open"), sep, chord("close")],
    },
    {
      label: "Edit",
      role: "editMenu",
      items: [...EDIT, sep, chord("search"), chord("chats")],
    },
    {
      label: "View",
      items: [
        chord("commands"),
        sep,
        chord("changes"),
        chord("files"),
        chord("terminal"),
        chord("zen"),
        sep,
        chord("reload"),
        chord("back"),
        chord("forward"),
        sep,
        ...ZOOM,
        sep,
        { kind: "act", act: "reload-shell", label: "Reload Toyon" },
        { kind: "act", act: "devtools", label: "Developer Tools", accelerator: "Alt+Cmd+I" },
      ],
    },
    { label: "Window", role: "windowMenu", items: [] },
    HELP,
  ];
}

/** The menus while a window that shows a page is in front. A menu's keys are the app's, whichever
 * window has the keyboard, so the shell's chords are left out: ⌘W there would close a pane in the
 * window behind. Here ⌘W and ⌘R are the system's, and they close and reload the page in front. */
export function pageMenuTemplate(opts: MenuOptions = {}): MenuSection[] {
  return [
    appSection(opts, false),
    { label: "File", items: [role("close")] },
    { label: "Edit", role: "editMenu", items: EDIT },
    { label: "View", items: [role("reload"), sep, ...ZOOM] },
    { label: "Window", role: "windowMenu", items: [] },
    HELP,
  ];
}
