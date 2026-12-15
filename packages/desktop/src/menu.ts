// The Mac app's menus, as plain data. The items that name a chord are built from the shell's own
// chord table and its wording, so a key is written once and a menu item can never drift from the
// shortcut it shows. Electron turns this into the real menu (electron/main.ts).

import { CHORD_LABELS, type ChordId, chordOf, isMenuToggle, MENU_TOGGLES, type MenuChecks } from "@toyon/shared";

/** what an item that is not a chord and not a system role does; the app's main process acts on it */
export type MenuAct =
  | "start"
  | "stop-quit"
  | "check-updates"
  | "restart-update"
  | "install-cli"
  | "reload-shell"
  | "devtools"
  | "fullscreen"
  | "emoji"
  | "help"
  | "notes"
  | "repo"
  | "report"
  | "logs";

export type MenuEntry =
  /** `check`: a toggle, marked while the shell says it is on (`MENU_TOGGLES`) */
  | { kind: "chord"; id: ChordId; label: string; accelerator: string; check?: true }
  | { kind: "role"; role: string }
  /** `hidden`: not shown until the app has reason to (a restart that would install something,
   * a Toyon to start), or never, for an item that is there for its key alone */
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
  ...(isMenuToggle(id) ? { check: true as const } : {}),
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
    role("services"),
    sep,
    role("hide"),
    role("hideOthers"),
    role("unhide"),
    sep,
    // one place in the menu, and one of the two in it (`daemonItems`)
    { kind: "act", act: "start", label: "Start Toyon", hidden: true },
    { kind: "act", act: "stop-quit", label: "Stop Toyon and Quit" },
    role("quit"),
  ],
});

/** Which of Start and Stop the Toyon menu shows. Start does something only while Toyon is not
 * running, and Stop only while it is: stopped, it is the plain Quit under it. */
export function daemonItems(up: boolean): Record<"start" | "stop-quit", boolean> {
  return { start: !up, "stop-quit": up };
}

/** What macOS is told before the menus are made. It adds Writing Tools, AutoFill, Start Dictation
 * and Emoji & Symbols to the end of any Edit menu, and each is one of its own settings read once,
 * as the app starts. Writing Tools and AutoFill go by the one key. None is documented: they are
 * the names AppKit reads, and a macOS that drops one shows its items again and breaks nothing. */
export const SYSTEM_EDIT_ITEMS_OFF: Record<string, boolean> = {
  NSAutoFillSystemInsertMenuEnabled: false,
  NSDisabledDictationMenuItem: true,
  NSDisabledCharacterPaletteMenuItem: true,
};

const EDIT: MenuEntry[] = [
  role("undo"),
  role("redo"),
  sep,
  role("cut"),
  role("copy"),
  role("paste"),
  role("pasteAndMatchStyle"),
  role("selectAll"),
  // The emoji picker's key was the key of the item macOS is told not to add
  // (`SYSTEM_EDIT_ITEMS_OFF`), so it is kept by an item nobody sees.
  { kind: "act", act: "emoji", label: "Emoji and Symbols", accelerator: "Ctrl+Cmd+Space", hidden: true },
];

/** Full screen is the app's own item and not the system role: macOS keeps a hidden twin of the
 * role's item for its second key, and Electron shows the twin when the menu opens, so the role
 * reads as two items. */
const ZOOM: MenuEntry[] = [
  role("resetZoom"),
  role("zoomIn"),
  role("zoomOut"),
  { kind: "act", act: "fullscreen", label: "Toggle Full Screen", accelerator: "Ctrl+Cmd+F" },
];

const HELP: MenuSection = {
  label: "Help",
  role: "help",
  items: [
    { kind: "act", act: "help", label: "Toyon Help" },
    { kind: "act", act: "notes", label: "Release Notes" },
    sep,
    { kind: "act", act: "repo", label: "Toyon on GitHub" },
    { kind: "act", act: "report", label: "Report a Problem" },
    sep,
    { kind: "act", act: "logs", label: "Show Logs" },
  ],
};

/** What the shell sent about its toggles, read as strictly as if a stranger had sent it: every
 * toggle named, each one a boolean, and nothing else taken. */
export function readChecks(raw: unknown): MenuChecks | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  const out = {} as MenuChecks;
  for (const id of MENU_TOGGLES) {
    const on = given[id];
    if (typeof on !== "boolean") return null;
    out[id] = on;
  }
  return out;
}

/** The menus follow the sections of the shell's shortcuts card, so a key is found under the same
 * word in both: its Worktrees are File, Find and Preview are menus of their own, and its Panels
 * are View. Edit is left to the system's own items. Only chords that act the same wherever the
 * keyboard is are listed: a key a text field keeps (the worktree walks, archive) would be taken
 * from the field by a menu that named it.
 *
 * The roles `reload` and `close` are left out on purpose: ⌘R and ⌘W are the shell's (reload the
 * preview, close a pane), and the system's would reload the whole shell and close the window. */
export function menuTemplate(opts: MenuOptions = {}): MenuSection[] {
  return [
    appSection(opts, true),
    {
      label: "File",
      items: [chord("new"), chord("project"), chord("refs"), sep, chord("close")],
    },
    { label: "Edit", role: "editMenu", items: EDIT },
    {
      label: "Find",
      items: [chord("quick-open"), chord("commands"), chord("search"), chord("chats")],
    },
    {
      label: "View",
      items: [
        chord("composer"),
        chord("changes"),
        chord("files"),
        chord("terminal"),
        chord("rail"),
        chord("design"),
        sep,
        ...ZOOM,
        sep,
        // the key a browser tab reloads the shell with
        { kind: "act", act: "reload-shell", label: "Reload Toyon", accelerator: "Cmd+Shift+R" },
        { kind: "act", act: "devtools", label: "Developer Tools", accelerator: "Alt+Cmd+I" },
      ],
    },
    {
      label: "Preview",
      items: [
        chord("pick"),
        chord("inspect"),
        chord("zen", "Full-bleed"),
        chord("routes"),
        sep,
        // under the menu's own word the three need no "in the preview"
        chord("reload", "Reload"),
        chord("back", "Back"),
        chord("forward", "Forward"),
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
