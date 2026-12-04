// How the chords are shown: the wording on the shortcuts card, which section they file under, and
// which alias a given browser should advertise instead of the primary key.
//
// Separate from chords.ts because the bridge bundles that file into every preview page and never
// renders a label. The chord table stays the single source of truth for what exists;
// `Record<ChordId, ...>` here makes a chord without wording a compile error.

import type { ChordEnv, ChordId } from "./chords.ts";
import { chordOf } from "./chords.ts";

export type ChordSection = "Find" | "Panels" | "Preview" | "Worktrees";

/** the card's two-column grid fills in this order: the two short sections share the top row and
 * the two long ones the bottom, so neither column carries a hole beside a tall neighbour */
export const CHORD_SECTIONS: readonly ChordSection[] = ["Find", "Preview", "Panels", "Worktrees"];

export interface ChordLabel {
  label: string;
  section: ChordSection;
  /** which alias the labels show instead of `key`, and in which environment: on Firefox because
   * the primary never reaches the page there, in an installed Chromium PWA because that is the one
   * place the browser gives the alias up */
  advertise?: { key: string; when: keyof ChordEnv };
  /** worded but not listed: a chord for the hand that already knows the one beside it, kept off
   * the card so the card stays the short list */
  hidden?: true;
}

/** The card reads each section in the order written here, so the order is the rule: the rows a
 * hand reaches for most sit at the top, and a chord that only toyon has (element to chat, the
 * command palette) sits above a key every browser already taught (reload). A new chord goes where
 * it is reached for, not at the end of its section. Nothing sorts by key: a person scans for the
 * verb and reads the key beside it. */
export const CHORD_LABELS: Record<ChordId, ChordLabel> = {
  "quick-open": { label: "jump to file", section: "Find" },
  commands: { label: "command palette", section: "Find", advertise: { key: "F1", when: "firefox" } },
  search: { label: "search in files", section: "Find" },
  chats: { label: "search in chats", section: "Find" },
  pick: { label: "element to chat", section: "Preview" },
  inspect: { label: "element to code", section: "Preview" },
  mark: { label: "picture to chat", section: "Preview" },
  zen: { label: "full-bleed preview", section: "Preview" },
  routes: { label: "go to page", section: "Preview" },
  reload: { label: "reload the preview", section: "Preview" },
  // never on the card: they are the browser's own back and forward keys, and the hand already has
  // them; the bar's arrows carry the hint for anyone who wonders
  back: { label: "back in the preview", section: "Preview", hidden: true },
  forward: { label: "forward in the preview", section: "Preview", hidden: true },
  composer: { label: "chat panel, with the editor's selection", section: "Panels" },
  changes: { label: "changes panel", section: "Panels" },
  files: { label: "files panel", section: "Panels" },
  terminal: { label: "terminal", section: "Panels" },
  rail: { label: "worktree panel", section: "Panels" },
  "panel-tab-next": { label: "next panel tab", section: "Panels" },
  "panel-tab-prev": { label: "previous panel tab", section: "Panels", hidden: true },
  "term-tab": { label: "next terminal tab", section: "Panels" },
  design: { label: "design system", section: "Panels" },
  keys: { label: "settings & shortcuts", section: "Panels" },
  // never on the card: it is only live in an installed app, and there it is the key the hand
  // already presses to close a pane
  close: { label: "close the pane", section: "Panels", hidden: true },
  new: { label: "new worktree", section: "Worktrees", advertise: { key: "n", when: "pwa" } },
  worktree: { label: "switch worktree", section: "Worktrees" },
  "wt-prev": { label: "previous worktree", section: "Worktrees", advertise: { key: "Tab", when: "pwa" } },
  "wt-next": { label: "next worktree", section: "Worktrees", advertise: { key: "Tab", when: "pwa" } },
  // the walk by order above, the walk back through your own order here; forward is the same pair
  // read the other way, as it is in every browser, and stays off the card like the panel's ⌥←
  "wt-back": { label: "back to the last worktree viewed", section: "Worktrees" },
  "wt-forward": { label: "forward through viewed worktrees", section: "Worktrees", hidden: true },
  "wt-unseen-prev": { label: "previous worktree worth a look", section: "Worktrees", hidden: true },
  "wt-unseen-next": { label: "next worktree worth a look", section: "Worktrees" },
  "wt-archive": { label: "archive worktree", section: "Worktrees" },
  "mark-unread": { label: "mark worktree unread", section: "Worktrees" },
  project: { label: "open project", section: "Worktrees" },
  refs: { label: "open a branch or PR", section: "Worktrees" },
};

/** named keys as they are drawn: KeyboardEvent.key spells the arrows and ⌫ out, and Tab stays a word */
const KEY_NAMES: Record<string, string> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Backspace: "⌫",
  Tab: "Tab",
};

/** "⌘⇧P" style label, showing the chord's advertised alias when the environment calls for it
 * (F1 on Firefox, ⌘N and ⌃Tab in an installed PWA). Other aliases stay unadvertised. */
export function chordLabel(id: ChordId, env: ChordEnv = {}): string {
  const c = chordOf(id);
  const shown = CHORD_LABELS[id];
  const key = shown.advertise && env[shown.advertise.when] ? shown.advertise.key : c.key;
  // a bare alias is the whole label: no modifier to draw
  if (key === c.bareAlias) return key;
  const text = key === "1-9" ? "1-9" : (KEY_NAMES[key] ?? key.toUpperCase());
  // the ⌃ alias brings its own modifiers: ⌃⇧Tab is the previous worktree though ⌥↑ has no ⇧
  const alias = key !== c.key && key === c.ctrlAlias?.key ? c.ctrlAlias : undefined;
  if (alias) return `⌃${alias.shift ? "⇧" : ""}${text}`;
  return `${c.alt ? "⌥" : c.ctrl ? "⌃" : "⌘"}${c.shift ? "⇧" : ""}${text}`;
}

/** the shortcuts card's rows, in section order; a hidden chord keeps its wording and stays off */
export function chordsInSection(section: ChordSection): ChordId[] {
  return (Object.keys(CHORD_LABELS) as ChordId[]).filter(
    (id) => CHORD_LABELS[id].section === section && !CHORD_LABELS[id].hidden,
  );
}
