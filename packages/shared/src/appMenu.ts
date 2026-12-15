// What the Mac app's menu and the shell say to each other beyond the press of a chord's item
// (chords.ts has that): an item that is no chord, and which of the menu's toggles are on.

import type { ChordId } from "./chords.ts";

/** the event the Mac app's menu sends into the shell for an item that is not one of its chords:
 * `detail` is an `AppMenuAsk` */
export const APP_MENU_EVENT = "toyon:menu";

/** what such an item asks the shell for: the release notes, in the view the shell reads them in */
export type AppMenuAsk = "release-notes";

/** The chords whose menu item shows a state: a panel that is on screen, the preview filling the
 * window. Only the shell knows which are on, so it tells the app, and the menu marks them. */
export const MENU_TOGGLES = [
  "composer",
  "changes",
  "files",
  "terminal",
  "rail",
  "design",
  "zen",
] as const satisfies readonly ChordId[];

export type MenuToggle = (typeof MENU_TOGGLES)[number];

/** which toggles are on, every one named */
export type MenuChecks = Record<MenuToggle, boolean>;

export const isMenuToggle = (id: ChordId): id is MenuToggle => (MENU_TOGGLES as readonly ChordId[]).includes(id);
